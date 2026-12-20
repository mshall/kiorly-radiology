import { createHash, createHmac, randomUUID } from "node:crypto";
import { withKiorlyEnv } from "./env-alias.ts";

/**
 * Kiorly Digital Health Passport, provider side: the adapter to the Kiorly partner routes
 *   POST {kiorex}/api/v1/partner/passport/redeem        { token, providerProduct, requestedFields?, providerName? }
 *   GET  {kiorex}/api/v1/partner/passport/approvals/:id
 * MODE mock | real (KIORLY_PASSPORT_MODE, default mock). The mock runs the same code path (same result shapes, same refusal codes) and needs no network.
 * Real signs the request exactly like every other Kiorly -> Kiorly call (X-Kiorly-Client-Key, -Timestamp, -Nonce, -Signature) with this tenant's integration client.
 * Nothing here ever logs or stores the token or a returned value.
 */

/**
 * TEMPORARY (readers-first deploy sequencing, 20 Dec 2026): the marketplace still emits the legacy-spelled key on the redeem
 * response until its rename PR merges. Prefer kiorlyPatientRef; fall back to the old key ONLY here.
 * TODO(remove with the marketplace passport-redeem rename PR): delete the fallback line so only kiorlyPatientRef is read.
 */
export function readRedeemPatientRef(j: Record<string, unknown>): string {
  return String(j.kiorlyPatientRef ?? j.kiorexPatientRef);
}

export type PassportMode = "mock" | "real";
export const passportMode = (env: Record<string, string | undefined> = process.env): PassportMode => (withKiorlyEnv(env).KIORLY_PASSPORT_MODE === "real" ? "real" : "mock");

export const PASSPORT_PRODUCT = "RADIOLOGY";
export const PASSPORT_REQUEST_FIELDS = ["name", "dob", "sex", "phone", "nationalIdLast4"] as const;

export interface PassportFields { name?: { ar?: string | null; en?: string | null }; dob?: string; sex?: string; phone?: string; nationalIdLast4?: string }

export type PassportResult =
  | { kind: "PENDING"; approvalId: string; expiresAt?: string; pollAfterSeconds: number }
  | { kind: "GRANTED"; kiorlyPatientRef: string; subjectKind: "SELF" | "DEPENDANT"; contactIsGuardian: boolean; grantedFields: string[]; notGrantedFields: string[]; fields: PassportFields }
  | { kind: "DENIED" | "EXPIRED" | "REVOKED" | "ALREADY_DELIVERED" };

/** Refusal from Kiorly (or the mock): `code` is the stable Kiorly code, e.g. PASSPORT_TOKEN_EXPIRED. */
export class PassportClientError extends Error {
  readonly status: number; readonly code: string;
  constructor(status: number, code: string, message?: string) { super(message ?? code); this.status = status; this.code = code; }
}

export interface PassportConn { baseUrl: string; clientKey: string; clientSecret: string }
export interface RedeemInput { token: string; requestedFields?: string[]; providerName?: string }
export interface MarketplacePassportClient {
  redeem(orgId: string, conn: PassportConn | null, i: RedeemInput): Promise<PassportResult>;
  approval(orgId: string, conn: PassportConn | null, approvalId: string): Promise<PassportResult>;
}

const HTTP_REFUSALS: Record<string, [number, string]> = {
  invalid: [401, "PASSPORT_TOKEN_INVALID"], expired: [410, "PASSPORT_TOKEN_EXPIRED"], replayed: [409, "PASSPORT_TOKEN_REPLAYED"], revoked_token: [403, "PASSPORT_TOKEN_REVOKED"],
  wrong_scope: [403, "PASSPORT_WRONG_SCOPE"], grant_required: [403, "PASSPORT_GRANT_REQUIRED"], disabled: [403, "FEATURE_DISABLED"], not_configured: [503, "HEALTH_PASSPORT_KEYS_NOT_CONFIGURED"], rate: [429, "PARTNER_RATE_LIMITED"],
};

/** Synthetic people only (no real data). The person is chosen by the token nonce. */
export const MOCK_PEOPLE = [
  { key: "p1", name: { ar: "منى حسن إبراهيم", en: "Mona Hassan Ibrahim" }, dob: "1990-05-17", sex: "FEMALE", phone: "+201000000101", nationalIdLast4: "1234" },
  { key: "p2", name: { ar: "كريم سمير عادل", en: "Karim Samir Adel" }, dob: "1984-11-02", sex: "MALE", phone: "+201000000102", nationalIdLast4: "5678" },
  { key: "p3", name: { ar: "ليلى خالد فتحي", en: "Layla Khaled Fathy" }, dob: "2001-03-09", sex: "FEMALE", phone: "+201000000103", nationalIdLast4: "9012" },
  { key: "p4", name: { ar: "ياسر نبيل مراد", en: "Yasser Nabil Mourad" }, dob: "1975-08-21", sex: "MALE", phone: "+201000000104", nationalIdLast4: "3456" },
  { key: "p5", name: { ar: "هدى رأفت سالم", en: "Hoda Raafat Salem" }, dob: "1968-01-30", sex: "FEMALE", phone: "+201000000105", nationalIdLast4: "7890" },
] as const;

/**
 * Mock token: `kxhp1.mock.<scenario>.<nonce>`. Scenarios:
 *   approve   first scan 202 pending, approved on the 2nd poll with every requested field
 *   partial   pending, approved with ONLY name and date of birth
 *   granted   a standing share: 200 immediately
 *   deny / expire / revoke   pending, then DENIED / EXPIRED / REVOKED on the poll
 *   invalid | expired | replayed | revoked_token | wrong_scope | grant_required | disabled | not_configured | rate   the redeem refusal of that name
 * A token is single use per mock process: scanning it again is 409 PASSPORT_TOKEN_REPLAYED. The person comes from the nonce prefix (`p1`, `p2_anything` .. p3; else p1).
 */
export const parseMockToken = (token: string): { scenario: string; nonce: string } | null => { const m = /^kxhp1\.mock\.([a-z_]+)\.([A-Za-z0-9_-]{1,40})$/.exec(token.trim()); return m ? { scenario: m[1]!, nonce: m[2]! } : null; };

interface MockApproval { orgId: string; scenario: string; person: (typeof MOCK_PEOPLE)[number]; requested: string[]; polls: number; delivered: boolean }

export class MockMarketplacePassportClient implements MarketplacePassportClient {
  private readonly used = new Set<string>();
  private readonly approvals = new Map<string, MockApproval>();
  private seq = 0;
  reset() { this.used.clear(); this.approvals.clear(); this.seq = 0; }

  /** Per provider organisation pseudonym, exactly like Kiorly: the same person gets a different ref in every organisation. */
  static refOf(orgId: string, personKey: string) { return "kxpr_" + createHash("sha256").update(`mock-passport|${PASSPORT_PRODUCT}|${orgId}|${personKey}`).digest("base64url").slice(0, 32); }

  private granted(orgId: string, person: (typeof MOCK_PEOPLE)[number], requested: string[], allow: readonly string[]): PassportResult {
    const want = requested.length ? requested : ["name", "dob", "sex", "phone"];
    const grantedFields = want.filter((f) => allow.includes(f));
    const fields: PassportFields = {};
    for (const f of grantedFields) { if (f === "name") fields.name = { ...person.name }; else if (f === "dob") fields.dob = person.dob; else if (f === "sex") fields.sex = person.sex; else if (f === "phone") fields.phone = person.phone; else if (f === "nationalIdLast4") fields.nationalIdLast4 = person.nationalIdLast4; }
    return { kind: "GRANTED", kiorlyPatientRef: MockMarketplacePassportClient.refOf(orgId, person.key), subjectKind: "SELF", contactIsGuardian: false, grantedFields, notGrantedFields: want.filter((f) => !allow.includes(f)), fields };
  }

  async redeem(orgId: string, _conn: PassportConn | null, i: RedeemInput): Promise<PassportResult> {
    const t = parseMockToken(i.token);
    if (!t) throw new PassportClientError(401, "PASSPORT_TOKEN_INVALID");
    const refusal = HTTP_REFUSALS[t.scenario];
    if (refusal) throw new PassportClientError(refusal[0], refusal[1]);
    if (!["approve", "partial", "granted", "deny", "expire", "revoke"].includes(t.scenario)) throw new PassportClientError(401, "PASSPORT_TOKEN_INVALID");
    if (this.used.has(i.token)) throw new PassportClientError(409, "PASSPORT_TOKEN_REPLAYED");
    this.used.add(i.token);
    const person = MOCK_PEOPLE.find((p) => p.key === t.nonce.split(/[_-]/)[0]) ?? MOCK_PEOPLE[0];
    const requested = i.requestedFields ?? [];
    if (t.scenario === "granted") return this.granted(orgId, person, requested, ["name", "dob", "sex", "phone", "nationalIdLast4"]);
    const id = `mock_ap_${++this.seq}_${createHash("sha256").update(`${orgId}|${i.token}`).digest("hex").slice(0, 8)}`;
    this.approvals.set(id, { orgId, scenario: t.scenario, person, requested, polls: 0, delivered: false });
    return { kind: "PENDING", approvalId: id, pollAfterSeconds: 3, expiresAt: new Date(Date.now() + 600_000).toISOString() };
  }

  async approval(orgId: string, _conn: PassportConn | null, approvalId: string): Promise<PassportResult> {
    const a = this.approvals.get(approvalId);
    if (!a || a.orgId !== orgId) throw new PassportClientError(404, "PASSPORT_APPROVAL_NOT_FOUND"); // another organisation's id is "not found"
    a.polls++;
    if (a.polls < 2) return { kind: "PENDING", approvalId, pollAfterSeconds: 3 };
    if (a.scenario === "deny") return { kind: "DENIED" };
    if (a.scenario === "expire") return { kind: "EXPIRED" };
    if (a.scenario === "revoke") return { kind: "REVOKED" };
    if (a.delivered) return { kind: "ALREADY_DELIVERED" };
    a.delivered = true;
    return this.granted(orgId, a.person, a.requested, a.scenario === "partial" ? ["name", "dob"] : ["name", "dob", "sex", "phone", "nationalIdLast4"]);
  }
}

/**
 * Kiorly partner request signature, the same scheme as @kiorly/contracts signKiorlyRequest (radiology does not vendor the contracts package):
 * X-Kiorly-Signature = base64url(HMAC-SHA256(secret, timestamp \n nonce \n METHOD \n path-without-query \n sha256hex(body))). The secret only signs and is never sent.
 */
export function signKiorlyRequest(conn: PassportConn, method: string, path: string, body: string, o: { timestamp?: string; nonce?: string } = {}): Record<string, string> {
  const timestamp = o.timestamp ?? String(Date.now()), nonce = o.nonce ?? randomUUID();
  const canonical = `${timestamp}
${nonce}
${method.toUpperCase()}
${path.split("?")[0]}
${createHash("sha256").update(body, "utf8").digest("hex")}`;
  return { "X-Kiorly-Client-Key": conn.clientKey, "X-Kiorly-Timestamp": timestamp, "X-Kiorly-Nonce": nonce, "X-Kiorly-Signature": createHmac("sha256", conn.clientSecret).update(canonical).digest("base64url") };
}

export class RealMarketplacePassportClient implements MarketplacePassportClient {
  private readonly doFetch: typeof fetch;
  constructor(doFetch: typeof fetch = fetch) { this.doFetch = doFetch; }

  private async call(conn: PassportConn | null, method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
    if (!conn) throw new PassportClientError(503, "PASSPORT_NOT_CONNECTED", "This radiology deployment has no Kiorly partner credentials");
    const raw = body === undefined ? "" : JSON.stringify(body);
    const headers = signKiorlyRequest(conn, method, path, raw);
    let res: Response;
    try { res = await this.doFetch(`${conn.baseUrl.replace(/\/+$/, "")}${path}`, { method, headers: { ...headers, ...(raw ? { "content-type": "application/json" } : {}) }, body: raw || undefined, signal: AbortSignal.timeout(8000) }); }
    catch { throw new PassportClientError(503, "PASSPORT_UNREACHABLE", "Kiorly could not be reached"); }
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status >= 400) throw new PassportClientError(res.status, typeof json.code === "string" ? json.code : `KIOREX_${res.status}`);
    return { status: res.status, json };
  }

  private map(status: number, j: Record<string, unknown>): PassportResult {
    const s = String(j.status ?? "");
    if (status === 202 || s === "PENDING_PATIENT_APPROVAL") return { kind: "PENDING", approvalId: String(j.approvalId ?? ""), expiresAt: typeof j.expiresAt === "string" ? j.expiresAt : undefined, pollAfterSeconds: Number(j.pollAfterSeconds ?? 3) };
    if (s === "GRANTED") {
      const f = (j.fields ?? {}) as PassportFields;
      return { kind: "GRANTED", kiorlyPatientRef: readRedeemPatientRef(j), subjectKind: j.subjectKind === "DEPENDANT" ? "DEPENDANT" : "SELF", contactIsGuardian: j.contactIsGuardian === true, grantedFields: (j.grantedFields as string[]) ?? [], notGrantedFields: (j.notGrantedFields as string[]) ?? [], fields: f };
    }
    if (s === "DENIED" || s === "EXPIRED" || s === "REVOKED" || s === "ALREADY_DELIVERED") return { kind: s };
    throw new PassportClientError(502, "PASSPORT_BAD_RESPONSE");
  }

  async redeem(_orgId: string, conn: PassportConn | null, i: RedeemInput) {
    const r = await this.call(conn, "POST", "/api/v1/partner/passport/redeem", { token: i.token, providerProduct: PASSPORT_PRODUCT, requestedFields: i.requestedFields ?? [...PASSPORT_REQUEST_FIELDS], ...(i.providerName ? { providerName: i.providerName } : {}) });
    return this.map(r.status, r.json);
  }
  async approval(_orgId: string, conn: PassportConn | null, approvalId: string) {
    const r = await this.call(conn, "GET", `/api/v1/partner/passport/approvals/${encodeURIComponent(approvalId)}`);
    return this.map(r.status, r.json);
  }
}
