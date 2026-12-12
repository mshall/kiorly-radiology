import { signControlPlaneRequest } from "@kiorly/contracts";
import { withKiorlyEnv } from "./env-alias.ts";

/**
 * Workspace stale check and observe-only authorization against Kiorly Passport and the marketplace registry. Standalone by default:
 * with nothing configured no call is made. A slow or failing service never blocks a request; the only refusal is Passport saying
 * the workspace the browser tab was opened in is stale.
 */
export const WORKSPACE_HEADER = "x-kiorly-workspace-context";
const PRODUCT = "radiology";
const AUTHORIZE_PATH = "/api/v1/identity/authorize/product";

type Env = Record<string, string | undefined>;
export interface GateInput { sub: string; localOrgId: string; localBranchId?: string; contextId?: string | string[] }

const checking = (env: Env) => !!(env.KIORLY_WORKSPACE_CHECK_URL && env.KIORLY_WORKSPACE_CHECK_KEY);
const observing = (env: Env) => env.KIORLY_AUTHZ_OBSERVE === "true" && !!(env.KIORLY_IDENTITY_URL && env.KIORLY_IDENTITY_PRODUCT_KEY && env.KIORLY_IDENTITY_PRODUCT_SECRET);
/** Cheap test so a caller can skip looking up the Passport subject when the feature is off. */
export const workspaceGateOn = (raw: Env = process.env) => { const env = withKiorlyEnv(raw); return checking(env) || observing(env); };

const seen = new Map<string, number>();
const fresh = (key: string) => (seen.get(key) ?? 0) > Date.now();
const remember = (key: string, ms: number) => { if (seen.size > 5000) seen.clear(); seen.set(key, Date.now() + ms); };

/** Records what the registry would decide. It never changes the outcome of a request, and logs no person identifiers. */
async function observe(i: GateInput, env: Env, send: typeof fetch): Promise<void> {
  try {
    const url = new URL(env.KIORLY_IDENTITY_URL!.replace(/\/+$/, "") + AUTHORIZE_PATH);
    const body = JSON.stringify({ sub: i.sub, permission: "VIEW_ORG", localOrgId: i.localOrgId, ...(i.localBranchId ? { localBranchId: i.localBranchId } : {}) });
    const { headers } = signControlPlaneRequest({ productKey: env.KIORLY_IDENTITY_PRODUCT_KEY!, productSecret: env.KIORLY_IDENTITY_PRODUCT_SECRET!, method: "POST", path: url.pathname, body });
    const res = await send(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body, signal: AbortSignal.timeout(2000) });
    if (!res.ok) return;
    const d = (await res.json()) as { allowed?: boolean; reasons?: string[] };
    if (d.allowed === false) console.warn(`[workspace-gate] authorize would deny org=${i.localOrgId} reasons=${(d.reasons ?? []).join(",")}`);
  } catch { /* standalone: the registry being away changes nothing */ }
}

/** True only when Passport answers that the tab's workspace context is stale. */
export async function workspaceStale(i: GateInput, raw: Env = process.env, send: typeof fetch = fetch): Promise<boolean> {
  const env = withKiorlyEnv(raw);
  if (observing(env)) {
    const key = `a ${i.sub} ${i.localOrgId} ${i.localBranchId ?? ""}`;
    if (!fresh(key)) { remember(key, 300_000); void observe(i, env, send); }
  }
  const id = i.contextId;
  if (!checking(env) || typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return false;
  const key = `c ${i.sub} ${id}`;
  if (fresh(key)) return false;
  try {
    const res = await send(`${env.KIORLY_WORKSPACE_CHECK_URL!.replace(/\/+$/, "")}/api/workspaces/context/check`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-kiorly-product": PRODUCT, authorization: `Bearer ${env.KIORLY_WORKSPACE_CHECK_KEY}` },
      body: JSON.stringify({ sub: i.sub, context_id: id }),
      signal: AbortSignal.timeout(1500),
    });
    if (res.status === 409) return true;
    if (res.ok) remember(key, 30_000);
  } catch { /* standalone */ }
  return false;
}
