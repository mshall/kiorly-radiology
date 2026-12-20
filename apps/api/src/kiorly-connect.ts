/**
 * Mode B: standalone Radiology asks to join the Kiorly marketplace (ADR-040).
 * Intake signing is `@kiorly/contracts` (shared with Clinic/Pharmacy/Lab/Dental).
 * State lives in config_versions key `kiorex_connect` (versioned, audited).
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { INTAKE_PATH, enrolmentIdOf, newIntakeNonce, signIntakeRequest } from "@kiorly/contracts";
import { providerOnboarding } from "@kiorly/engines";
import { DomainError } from "@kiorly/radiology-domain";
import type { Principal } from "./auth.ts";
import { requirePermission } from "./auth.ts";
import { audit } from "./db.ts";
import type { Deps } from "./deps.ts";
import { canRequest, computeRadiologySteps, progressPct, type ConnectStatus, type ConnectStep } from "./kiorly-connect.logic.ts";
import { withKiorlyEnv } from "./env-alias.ts";
import { breakerFetch, MarketplaceCircuitOpenError } from "./marketplace-breaker.ts";

/**
 * Provider policy advice from the shared engines helper (engines 0.14.0 providerOnboarding.adviceFor, OB-06): no local copy of the policy mapping. The
 * applicant's own statements are the organisation type and operating mode; `verification` holds only what Kiorly records (FIXTURE here: advice is display
 * only and never activates anything). An unknown market fails closed in the engine; the screen then shows no advice instead of a wrong one.
 */
function radiologyProviderPolicy(input: { market?: string; status: ConnectStatus; termsAccepted: boolean }): providerOnboarding.ProviderPolicyAdvice | null {
  const marketplaceIntent = ["REQUESTED", "CHANGES_REQUESTED", "APPROVED", "PAUSED"].includes(input.status);
  try {
    return providerOnboarding.adviceFor({
      verticals: ["RADIOLOGY"], market: (input.market ?? "EG").toUpperCase().slice(0, 2) || "EG", organizationType: "SINGLE_BRANCH",
      operatingMode: marketplaceIntent ? "KIOREX_MARKETPLACE" : "KIORLY_STANDALONE", status: "CONFIGURATION_IN_PROGRESS",
      verification: { verificationMode: "FIXTURE", agreementsSigned: input.termsAccepted, subscriptionReady: true, payReady: false, workspaceProvisioned: true, marketplaceEligible: marketplaceIntent },
    });
  } catch (e) {
    if ((e as { code?: string }).code === "UNKNOWN_MARKET") return null;
    throw e;
  }
}

const KEY = "kiorex_connect";
const TERMS = "2026-12";
type Doc = {
  status: ConnectStatus;
  terms?: { at: string; userId: string; version: string };
  payoutLabel?: string;
  request?: { id: string; submittedAt: string; clientKey: string };
  intakeKeyEnc?: string;
  kiorex?: { status: string; at: string };
  contactEmail?: string;
};

/**
 * Key for the Connect status token and the sealed intake key. In production (RM_MODE=production) it must be INTEGRATION_KEK of 32+ characters: without it
 * Connect fails closed (SECRETS_NOT_CONFIGURED) instead of using the development key, which is public in this repository. Development keeps the fallback.
 */
const DEV_KEK = "dev-kek-change-me-dev-kek-change-me!";
export const connectKek = (env: Record<string, string | undefined> = process.env): string => {
  const k = env.INTEGRATION_KEK;
  if (env.RM_MODE === "production") { if (!k || k.length < 32 || k === DEV_KEK) throw new DomainError("SECRETS_NOT_CONFIGURED", "Kiorly Connect needs INTEGRATION_KEK (32+ characters) in production"); return k; }
  return k ?? DEV_KEK;
};
const kek = () => connectKek();
/** v2: AES-256-GCM under the key (the intake key is unreadable without it). v1 (base64 plus an HMAC tag: integrity only, readable) is still opened, never written. */
const seal = (s: string) => {
  const k = createHash("sha256").update(kek()).digest(); const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", k, iv); const ct = Buffer.concat([c.update(s, "utf8"), c.final()]);
  return `v2.${iv.toString("base64url")}.${ct.toString("base64url")}.${c.getAuthTag().toString("base64url")}`;
};
export const sealForTest = (s: string) => seal(s);
export const unseal = (enc: string): string | undefined => {
  const p = enc.split(".");
  if (p.length !== 4) return undefined;
  const k = createHash("sha256").update(kek()).digest();
  if (p[0] === "v2") {
    try {
      const tag = Buffer.from(p[3]!, "base64url");
      if (tag.length !== 16) return undefined;
      const d = createDecipheriv("aes-256-gcm", k, Buffer.from(p[1]!, "base64url"), { authTagLength: 16 });
      d.setAuthTag(tag);
      return Buffer.concat([d.update(Buffer.from(p[2]!, "base64url")), d.final()]).toString("utf8");
    } catch { return undefined; }
  }
  if (p[0] !== "v1") return undefined;
  const s = Buffer.from(p[2]!, "base64url").toString("utf8");
  const tag = createHmac("sha256", k).update(s).digest("base64url");
  return tag === p[3] ? s : undefined;
};
const isEnrolment = (code: unknown): code is string => typeof code === "string" && !!enrolmentIdOf(code);
const marketplaceHost = () => (withKiorlyEnv(process.env).KIORLY_BASE_URL ?? withKiorlyEnv(process.env).KIORLY_API_URL ?? "http://localhost:4000").replace(/\/+$/, "").replace(/\/api\/v1$/, "");
const publicApiBase = () => (process.env.PUBLIC_API_BASE_URL ?? `http://localhost:${process.env.PORT ?? "3300"}`).replace(/\/+$/, "");
const deriveStatusToken = (orgId: string) => createHmac("sha256", createHash("sha256").update(kek()).digest()).update(`kiorex-connect-status:${orgId}`).digest("base64url");
const newClientKey = () => `kr_${randomBytes(9).toString("hex")}`;
const newSecret = () => randomBytes(32).toString("base64url");

/**
 * DS-2 SP-6: the Connect intake POST is Radiology's non-essential marketplace call (a centre can retry it; care and billing never wait on it).
 * It goes through the shared timeout + circuit breaker (marketplace-breaker.ts). While the circuit is open the call fails fast and the request
 * answers PROVIDER_ERROR honestly ("temporarily unavailable") without touching the network; nothing is recorded as REQUESTED in that case.
 */
export async function postConnectIntake(url: string, init: { headers: Record<string, string>; body: string }, deps: { fetchImpl?: typeof fetch; now?: () => number; threshold?: number; cooldownMs?: number } = {}): Promise<Response> {
  try {
    return await breakerFetch("CONNECT_INTAKE", url, { method: "POST", headers: init.headers, body: init.body, timeoutMs: 8_000 }, deps);
  } catch (e) {
    if (e instanceof MarketplaceCircuitOpenError) throw new DomainError("PROVIDER_ERROR", "Kiorly marketplace is temporarily unavailable; try again shortly");
    throw new DomainError("PROVIDER_ERROR", "Kiorly could not be reached");
  }
}

export function marketplaceConnectApi(d: Deps) {
  const { db } = d;

  async function loadDoc(orgId: string): Promise<Doc> {
    const r = await db.tenant(orgId, (c) => c.query("select value from config_versions where org_id=$1 and key=$2 order by version desc limit 1", [orgId, KEY]));
    return (r.rows[0]?.value as Doc | undefined) ?? { status: "STANDALONE" };
  }
  async function saveDoc(p: Principal, next: Doc) {
    await db.tenant(p.orgId, async (c) => {
      const cur = await c.query("select coalesce(max(version),0) v from config_versions where org_id=$1 and key=$2", [p.orgId, KEY]);
      const version = (cur.rows[0].v as number) + 1;
      await c.query("insert into config_versions(org_id,key,version,value,created_by,reason) values($1,$2,$3,$4,$5,$6)", [p.orgId, KEY, version, JSON.stringify(next), p.userId, "kiorex_connect"]);
      await audit(c, p.orgId, p.userId, "KIOREX_CONNECT_STATE", "config", KEY, { status: next.status, requestId: next.request?.id ?? null });
    });
  }

  async function facts(orgId: string, status: ConnectStatus, doc: Doc) {
    const rows = await db.tenant(orgId, async (c) => {
      const branches = (await c.query("select id, licence_no, radiation_licence_no from branches where org_id=$1", [orgId])).rows;
      const services = (await c.query("select id, price_minor from services where org_id=$1", [orgId])).rows;
      return { branches, services };
    });
    return {
      status,
      branches: rows.branches.length,
      services: rows.services.length,
      pricedServices: rows.services.filter((s) => s.price_minor != null && Number(s.price_minor) > 0).length,
      branchesMissingLicence: rows.branches.filter((b) => !String(b.licence_no ?? "").trim()).length,
      branchesMissingRadiationLicence: rows.branches.filter((b) => !String(b.radiation_licence_no ?? "").trim()).length,
      termsAccepted: !!doc.terms,
      payoutLabel: !!doc.payoutLabel,
      liveOnKiorly: status === "APPROVED",
    };
  }

  async function get(p: Principal) {
    requirePermission(p, "radiology.admin");
    const doc = await loadDoc(p.orgId);
    const org = (await db.system((c) => c.query("select kiorex, name, country from organizations where id=$1", [p.orgId]))).rows[0];
    const status: ConnectStatus = org?.kiorex === "CONNECTED" && !doc.request ? "APPROVED" : doc.status;
    const steps = computeRadiologySteps(await facts(p.orgId, status, doc));
    const providerPolicy = radiologyProviderPolicy({ market: org?.country as string | undefined, status, termsAccepted: !!doc.terms });
    return {
      status,
      progress: progressPct(steps),
      canRequest: canRequest(steps, status),
      steps,
      kiorex: doc.kiorex ?? null,
      requestId: doc.request?.id ?? null,
      clientKey: doc.request?.clientKey ?? null,
      enrolmentCodeRequired: !doc.intakeKeyEnc,
      termsVersion: TERMS,
      payoutLabel: doc.payoutLabel ?? null,
      terms: doc.terms ? { at: doc.terms.at, version: doc.terms.version } : null,
      kind: "RADIOLOGY" as const,
      providerPolicy,
    };
  }

  async function acceptTerms(p: Principal, version: string) {
    requirePermission(p, "radiology.admin");
    if (version !== TERMS) throw new DomainError("INVALID_INPUT", "Reload: terms version changed");
    const doc = await loadDoc(p.orgId);
    await saveDoc(p, { ...doc, status: doc.status === "STANDALONE" ? "CONSENTED" : doc.status, terms: { at: new Date().toISOString(), userId: p.userId, version } });
    return get(p);
  }

  async function setPayout(p: Principal, label: unknown) {
    requirePermission(p, "radiology.admin");
    if (typeof label !== "string" || label.trim().length < 2 || label.trim().length > 40) throw new DomainError("INVALID_INPUT", "Enter a short payout label (2–40 characters)");
    if (/\d{6,}/.test(label.replace(/[\s-]/g, ""))) throw new DomainError("INVALID_INPUT", "Bank account numbers are never stored here");
    const doc = await loadDoc(p.orgId);
    await saveDoc(p, { ...doc, payoutLabel: label.trim() });
    return get(p);
  }

  /** Submit signed connection request to Kiorly (enrolment code first time; intake key thereafter). */
  async function request(p: Principal, o: { enrolmentCode?: string; contactEmail?: string } = {}) {
    requirePermission(p, "radiology.admin");
    kek(); // fail closed before anything is generated or sent
    const state = await get(p);
    const doc0 = await loadDoc(p.orgId);
    if (!state.canRequest && state.status !== "REQUESTED") throw new DomainError("CONFLICT", "Finish every required Connect step first");
    const code = o.enrolmentCode?.trim();
    const intakeKey = doc0.intakeKeyEnc ? unseal(doc0.intakeKeyEnc) : undefined;
    if (code && !isEnrolment(code)) throw new DomainError("INVALID_INPUT", "Enrolment code is not valid");
    if (!code && !intakeKey) throw new DomainError("CONFLICT", "Enter the enrolment code Kiorly gave you");
    const org = (await db.system((c) => c.query("select name, country from organizations where id=$1", [p.orgId]))).rows[0];
    const clientKey = newClientKey();
    const clientSecret = newSecret();
    const webhookSecret = newSecret();
    const body = JSON.stringify({
      nonce: newIntakeNonce(),
      statusToken: deriveStatusToken(p.orgId),
      kind: "RADIOLOGY",
      orgRef: p.orgId,
      name: org?.name ?? p.orgId,
      market: (org?.country as string) ?? "EG",
      locale: "en",
      contactEmail: o.contactEmail ?? doc0.contactEmail,
      baseUrl: publicApiBase(),
      clientKey,
      clientSecret,
      webhookSecret,
      readiness: {
        operatingMode: "KIOREX_MARKETPLACE",
        counts: { facilities: state.steps.find((s) => s.key === "facility")?.detail?.branches, services: state.steps.find((s) => s.key === "catalogue")?.detail?.services },
        documents: { licence: state.steps.find((s) => s.key === "licence")?.status === "done" },
        termsAcceptedAt: doc0.terms?.at,
        termsVersion: doc0.terms?.version,
        steps: state.steps.map((s: ConnectStep) => ({ key: s.key, status: s.status })),
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const host = marketplaceHost();
    const headers = signIntakeRequest({ secret: code ?? intakeKey!, body, timestamp: ts, enrolmentCode: code });
    const res = await postConnectIntake(`${host}/api/v1${INTAKE_PATH}`, { headers, body });
    if (!res.ok) {
      throw new DomainError(
        res.status === 401 ? "INVALID_SIGNATURE" : "CONFLICT",
        res.status === 401 ? "Kiorly rejected the enrolment code" : "Kiorly rejected the connection request",
      );
    }
    const sent = (await res.json()) as { id: string; intakeKey?: string };
    const next: Doc = {
      ...doc0,
      status: "REQUESTED",
      request: { id: sent.id, submittedAt: new Date().toISOString(), clientKey },
      contactEmail: o.contactEmail ?? doc0.contactEmail,
      ...(sent.intakeKey ? { intakeKeyEnc: seal(sent.intakeKey) } : {}),
    };
    await saveDoc(p, next);
    return { ...(await get(p)), credentials: { clientKey, clientSecret, webhookSecret, shownOnce: true } };
  }

  return { kiorlyConnectGet: get, kiorlyConnectAcceptTerms: acceptTerms, kiorlyConnectSetPayout: setPayout, kiorlyConnectRequest: request };
}
