import { randomUUID } from "node:crypto";
import { credentialEvent } from "./credential-events.ts";
import { credentialExpiry } from "@kiorly/engines";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { featureOn } from "./pacs-integration.ts";
import { getConfig } from "./setup.ts";

/**
 * S12 staff credential register (wave 2 wc-radiology), modelled on Kiorly Clinic PRVER, on the shared @kiorly/engines `credentialExpiry` rule.
 * - A centre admin enters a credential (licence, syndicate registration, specialty certificate, radiation safety...); a DIFFERENT admin verifies it against
 *   the issuer (four eyes; the engine also refuses self-verification and verifying an expired document). Suspend and revoke need a reason.
 * - The register, not the session token, decides who may sign a report or approve a screening rule (ADR-029 / KA-13: Passport carries no licence). A
 *   credential past its expiry date is EXPIRED whatever the stored status says. The block is a safety control (ADR-025): it is never behind a flag.
 * - Expiry alerts (90, 60, 30, 7 days, then expired) are listed for the admins and raised once each; only the alert list is behind radiology.credential_alerts.
 */
export type Right = "report-signing" | "screening-rule-approval";
export const DEFAULT_RIGHT_RULES: Readonly<Record<Right, credentialExpiry.RightRule>> = {
  "report-signing": { right: "report-signing", requires: [{ anyOf: ["PROFESSIONAL_LICENCE"] }, { anyOf: ["SYNDICATE_REGISTRATION"] }] },
  "screening-rule-approval": { right: "screening-rule-approval", requires: [{ anyOf: ["PROFESSIONAL_LICENCE"] }] },
};
const bad = (m: string) => new DomainError("INVALID_INPUT", m);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (iso: string) => iso.slice(0, 10);
/** A PostgreSQL `date` arrives as local midnight: read the local calendar day (toISOString would move it a day back east of UTC). */
const asDate = (v: unknown) => (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}` : typeof v === "string" ? v.slice(0, 10) : undefined);
export function rowToCredential(r: Record<string, any>): credentialExpiry.Credential {
  return { credentialId: r.id, orgRef: r.org_id, staffRef: r.staff_ref, kind: r.kind, issuer: r.issuer, number: r.number, status: r.status,
    ...(r.issued_on ? { issuedOn: asDate(r.issued_on) } : {}), ...(r.expires_on ? { expiresOn: asDate(r.expires_on) } : {}), ...(r.verified_by ? { verifiedBy: r.verified_by } : {}),
    ...(r.verified_at ? { verifiedAt: new Date(r.verified_at).toISOString() } : {}), ...(r.document_ref ? { documentRef: r.document_ref } : {}), ...(r.scope ? { scope: r.scope } : {}) };
}
const view = (r: Record<string, any>, on: string) => { const c = rowToCredential(r); return { ...c, effectiveStatus: credentialExpiry.effectiveStatus(c, day(on)), statusReason: r.status_reason ?? null, createdBy: r.created_by }; };

/**
 * What the register says about a person's right on a date, in the shape the radiology domain's signer check expects: VERIFIED when the right is held;
 * otherwise VERIFIED with the past expiry date when the only problem is a lapsed credential (LICENCE_EXPIRED), else UNVERIFIED (CREDENTIAL_NOT_VERIFIED).
 */
export async function credentialStanding(c: Tx, orgId: string, staffRef: string, right: Right, nowIso: string): Promise<{ credentialStatus: "VERIFIED" | "UNVERIFIED"; licenceExpiresAt: string | null; decision: credentialExpiry.RightDecision }> {
  const rules = await getConfig<Partial<Record<Right, credentialExpiry.RightRule>>>(c, orgId, "credential_rules", {});
  const rule = rules[right] ?? DEFAULT_RIGHT_RULES[right];
  const creds = (await c.query("select * from staff_credentials where org_id=$1 and staff_ref=$2", [orgId, staffRef])).rows.map(rowToCredential);
  const decision = credentialExpiry.decideRight(rule, creds, { orgRef: orgId, staffRef, on: day(nowIso) });
  if (decision.allowed) return { credentialStatus: "VERIFIED", licenceExpiresAt: decision.expiresOn ? `${decision.expiresOn}T23:59:59.999Z` : null, decision };
  // only lapsed: every requirement has a VERIFIED credential that would satisfy it but for its expiry date
  const asIfValid = creds.map((x) => (x.status === "VERIFIED" ? { ...x, expiresOn: undefined } : x)) as credentialExpiry.Credential[];
  const lapsed = credentialExpiry.decideRight(rule, asIfValid, { orgRef: orgId, staffRef, on: day(nowIso) });
  if (lapsed.allowed) { const exp = creds.filter((x) => x.status === "VERIFIED" && x.expiresOn && x.expiresOn < day(nowIso)).map((x) => x.expiresOn!).sort()[0] ?? day(nowIso); return { credentialStatus: "VERIFIED", licenceExpiresAt: `${exp}T00:00:00.000Z`, decision }; }
  return { credentialStatus: "UNVERIFIED", licenceExpiresAt: null, decision };
}

export function credentialsApi(d: Deps) {
  const { db } = d;
  async function load(c: Tx, orgId: string, id: string) { const r = (await c.query("select * from staff_credentials where org_id=$1 and id=$2 for update", [orgId, id])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "credential"); return r; }

  async function addCredential(p: Principal, i: { staffRef?: unknown; kind?: unknown; issuer?: unknown; number?: unknown; scope?: unknown; issuedOn?: unknown; expiresOn?: unknown; documentRef?: unknown }) {
    requirePermission(p, "radiology.admin");
    if (typeof i.staffRef !== "string" || !i.staffRef.trim() || i.staffRef.length > 128) throw bad("staffRef is required");
    if (!credentialExpiry.CREDENTIAL_KINDS.includes(i.kind as credentialExpiry.CredentialKind)) throw bad(`kind must be one of ${credentialExpiry.CREDENTIAL_KINDS.join(", ")}`);
    for (const [k, v] of [["issuer", i.issuer], ["number", i.number]] as const) if (typeof v !== "string" || !v.trim() || v.length > 200) throw bad(`${k} is required`);
    for (const [k, v] of [["issuedOn", i.issuedOn], ["expiresOn", i.expiresOn]] as const) if (v !== undefined && v !== null && (typeof v !== "string" || !DAY.test(v))) throw bad(`${k} must be YYYY-MM-DD`);
    if (typeof i.issuedOn === "string" && typeof i.expiresOn === "string" && i.expiresOn <= i.issuedOn) throw bad("the expiry must be after the issue date");
    const id = `cred_${randomUUID().slice(0, 12)}`;
    return db.tenant(p.orgId, async (c) => {
      const r = (await c.query("insert into staff_credentials(org_id,id,staff_ref,kind,issuer,number,scope,issued_on,expires_on,document_ref,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *",
        [p.orgId, id, (i.staffRef as string).trim(), i.kind, (i.issuer as string).trim(), (i.number as string).trim(), typeof i.scope === "string" ? i.scope.trim() || null : null, i.issuedOn ?? null, i.expiresOn ?? null, typeof i.documentRef === "string" ? i.documentRef : null, p.userId])).rows[0]!;
      await audit(c, p.orgId, p.userId, "CREDENTIAL_ADDED", "credential", id, { staffRef: r.staff_ref, kind: r.kind });
      return view(r, d.now());
    });
  }
  async function verifyCredential(p: Principal, id: string) {
    requirePermission(p, "radiology.admin"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const r = await load(c, p.orgId, id);
      if (r.created_by === p.userId) throw new DomainError("FOUR_EYES_REQUIRED", "the person who entered a credential cannot verify it");
      if (r.status !== "UNVERIFIED") throw new DomainError("INVALID_TRANSITION", `a ${r.status} credential is not verified again`);
      let v: credentialExpiry.Credential;
      try { v = credentialExpiry.verify(rowToCredential(r), { verifierRef: p.userId, at: now, on: day(now) }); } catch (e) { throw new DomainError("CREDENTIAL_NOT_VERIFIABLE", (e as Error).message); }
      const u = (await c.query("update staff_credentials set status='VERIFIED', verified_by=$3, verified_at=$4, updated_at=now() where org_id=$1 and id=$2 returning *", [p.orgId, id, v.verifiedBy, v.verifiedAt])).rows[0]!;
      await audit(c, p.orgId, p.userId, "CREDENTIAL_VERIFIED", "credential", id, { staffRef: u.staff_ref, kind: u.kind });
      await credentialEvent(c, p.orgId, u, "VERIFIED", { at: now, actorRef: p.userId });
      return view(u, now);
    });
  }
  async function setCredentialStatus(p: Principal, id: string, to: "SUSPENDED" | "REVOKED", reason: unknown) {
    requirePermission(p, "radiology.admin");
    if (typeof reason !== "string" || reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a reason is required");
    return db.tenant(p.orgId, async (c) => {
      const r = await load(c, p.orgId, id);
      if (r.status === "REVOKED") throw new DomainError("INVALID_TRANSITION", "a revoked credential stays revoked");
      const u = (await c.query("update staff_credentials set status=$3, status_reason=$4, updated_at=now() where org_id=$1 and id=$2 returning *", [p.orgId, id, to, reason.trim()])).rows[0]!;
      await audit(c, p.orgId, p.userId, `CREDENTIAL_${to}`, "credential", id, { staffRef: u.staff_ref, kind: u.kind });
      if (to === "REVOKED") await credentialEvent(c, p.orgId, u, "REVOKED", { at: d.now(), actorRef: p.userId });
      return view(u, d.now());
    });
  }
  async function listCredentials(p: Principal, staffRef?: string) {
    if (staffRef !== p.userId) requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => ({ credentials: (await c.query("select * from staff_credentials where org_id=$1 and ($2::text is null or staff_ref=$2) order by staff_ref, kind, created_at desc limit 1000", [p.orgId, staffRef ?? null])).rows.map((r) => view(r, d.now())) }));
  }
  /** Whether a person holds a right today (for the UI: "you cannot sign reports until your licence is verified"). */
  async function credentialRight(p: Principal, right: string, staffRef?: string) {
    const who = staffRef ?? p.userId; if (who !== p.userId) requirePermission(p, "radiology.admin");
    if (!(right in DEFAULT_RIGHT_RULES)) throw bad("unknown right");
    return db.tenant(p.orgId, async (c) => { const s = await credentialStanding(c, p.orgId, who, right as Right, d.now()); return { ...s.decision, credentialStatus: s.credentialStatus }; /* the requested staff reference is not echoed (tenant sweep) */ });
  }
  /** Expiry alerts due today (radiology.credential_alerts, ON by default); `raise` records them so each is raised once (a daily job or the admin screen). */
  async function credentialAlerts(p: Principal, o: { raise?: boolean } = {}) {
    requirePermission(p, "radiology.admin"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      if (!(await featureOn(c, p.orgId, "radiology.credential_alerts"))) throw new DomainError("FEATURE_DISABLED", "radiology.credential_alerts is off for this organisation");
      const creds = (await c.query("select * from staff_credentials where org_id=$1 and status in ('VERIFIED','EXPIRED')", [p.orgId])).rows.map(rowToCredential);
      const alerts = credentialExpiry.expiryAlerts(creds, p.orgId, day(now));
      const sent = new Set((await c.query("select dedupe_key from credential_alerts_sent where org_id=$1", [p.orgId])).rows.map((r) => r.dedupe_key as string));
      const fresh = alerts.filter((a) => !sent.has(a.dedupeKey));
      if (o.raise) for (const a of fresh) { await c.query("insert into credential_alerts_sent(org_id,dedupe_key,credential_id,level) values($1,$2,$3,$4) on conflict do nothing", [p.orgId, a.dedupeKey, a.credentialId, a.level]);
        { const row = (await c.query("select id, staff_ref, kind, expires_on from staff_credentials where org_id=$1 and id=$2", [p.orgId, a.credentialId])).rows[0]; if (row) await credentialEvent(c, p.orgId, row, a.level === "EXPIRED" ? "EXPIRED" : "EXPIRING", { at: now }); } await audit(c, p.orgId, p.userId, "CREDENTIAL_ALERT", "credential", a.credentialId, { level: a.level, expiresOn: a.expiresOn }); }
      return { alerts: alerts.map((a) => ({ ...a, raised: sent.has(a.dedupeKey) || !!o.raise })), newlyRaised: o.raise ? fresh.length : 0 };
    });
  }
  return { addCredential, verifyCredential, suspendCredential: (p: Principal, id: string, reason: unknown) => setCredentialStatus(p, id, "SUSPENDED", reason), revokeCredential: (p: Principal, id: string, reason: unknown) => setCredentialStatus(p, id, "REVOKED", reason), listCredentials, credentialRight, credentialAlerts };
}
