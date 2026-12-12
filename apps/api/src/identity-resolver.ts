import { signControlPlaneRequest, type RegistryResolver } from "@kiorly/contracts";
import { withKiorlyEnv } from "./env-alias.ts";

const PATH = "/api/v1/identity-resolver/matches";

/**
 * Read-only lookup in the canonical identity registry. Any of the three variables unset = standalone: no resolver, so records stay
 * UNMAPPED. Names are not sent: the registry matches on licence registrations and the Passport subject only.
 */
export function registryResolver(raw: Record<string, string | undefined> = process.env, send: typeof fetch = fetch): RegistryResolver | undefined {
  const env = withKiorlyEnv(raw);
  const base = env.KIORLY_IDENTITY_URL?.replace(/\/+$/, "");
  const productKey = env.KIORLY_IDENTITY_PRODUCT_KEY;
  const productSecret = env.KIORLY_IDENTITY_PRODUCT_SECRET;
  if (!base || !productKey || !productSecret) return undefined;
  return async ({ nameEn: _en, nameAr: _ar, ...record }) => {
    const url = new URL(base + PATH);
    const body = JSON.stringify({ ...record, licences: record.licences.slice(0, 10) });
    const { headers } = signControlPlaneRequest({ productKey, productSecret, method: "POST", path: url.pathname, body });
    const res = await send(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body, signal: AbortSignal.timeout(2000) });
    if (!res.ok) throw new Error(`registry answered ${res.status}`);
    const { matches } = (await res.json()) as { matches?: Awaited<ReturnType<RegistryResolver>> };
    if (!Array.isArray(matches)) throw new Error("registry answer has no matches");
    return matches;
  };
}
