import { DomainError } from "@kiorly/radiology-domain";
import { audit } from "./db.ts";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import type { Deps } from "./deps.ts";
import { MockMarketplacePassportClient, PASSPORT_REQUEST_FIELDS, PassportClientError } from "./kiorly-passport.client.ts";
import type { MarketplacePassportClient, PassportFields, PassportResult } from "./kiorly-passport.client.ts";
import type { IdentityMatchResponse, IdentityQuery } from "./patient-identity.ts";

export const PASSPORT_REF_RE = /^kxpr_[A-Za-z0-9_-]{8,64}$/;

/** The staff-facing meaning of a Kiorly refusal. Closed codes only: nothing from the token or the person is ever echoed. */
const REFUSAL: Record<string, string> = {
  PASSPORT_TOKEN_INVALID: "PASSPORT_TOKEN_INVALID", PASSPORT_TOKEN_EXPIRED: "PASSPORT_TOKEN_EXPIRED", PASSPORT_TOKEN_REPLAYED: "PASSPORT_TOKEN_REPLAYED", PASSPORT_TOKEN_REVOKED: "PASSPORT_TOKEN_REVOKED",
  PASSPORT_WRONG_SCOPE: "PASSPORT_WRONG_SCOPE", PASSPORT_WRONG_PURPOSE: "PASSPORT_WRONG_PURPOSE", PASSPORT_GRANT_REQUIRED: "PASSPORT_GRANT_REQUIRED", PASSPORT_SUBJECT_UNAVAILABLE: "PASSPORT_SUBJECT_UNAVAILABLE",
  PASSPORT_APPROVAL_NOT_FOUND: "PASSPORT_APPROVAL_NOT_FOUND", FEATURE_DISABLED: "PASSPORT_DISABLED", HEALTH_PASSPORT_KEYS_NOT_CONFIGURED: "PASSPORT_NOT_AVAILABLE", PARTNER_RATE_LIMITED: "PASSPORT_RATE_LIMITED",
  PASSPORT_UNREACHABLE: "PASSPORT_UNREACHABLE", PASSPORT_NOT_CONNECTED: "PASSPORT_NOT_CONNECTED",
};
export function mapPassportError(e: unknown): never {
  if (e instanceof PassportClientError) throw new DomainError(REFUSAL[e.code] ?? "PASSPORT_REFUSED", "The Kiorly Passport request was refused");
  throw e;
}

export interface PassportDraft { fullName: string; nameAr?: string; nameEn?: string; phone?: string; dob?: string; sex?: "F" | "M"; nationalIdLast4?: string }

/** Granted fields -> a prefilled draft for the registration form. Only what was granted; nothing is guessed (no age -> birth date, no full national id). */
export function draftFromFields(f: PassportFields): PassportDraft | null {
  const nameAr = f.name?.ar?.trim() || undefined, nameEn = f.name?.en?.trim() || undefined;
  const fullName = nameAr ?? nameEn;
  if (!fullName) return null;
  const sex = f.sex?.toUpperCase();
  return { fullName, ...(nameAr ? { nameAr } : {}), ...(nameEn ? { nameEn } : {}), ...(f.phone ? { phone: f.phone } : {}), ...(f.dob ? { dob: f.dob } : {}), ...(sex === "FEMALE" || sex === "F" ? { sex: "F" as const } : sex === "MALE" || sex === "M" ? { sex: "M" as const } : {}), ...(f.nationalIdLast4 ? { nationalIdLast4: f.nationalIdLast4 } : {}) };
}

type RegisterCore = (p: Principal, i: { fullName: string; dob: string; phone?: string; sex?: "M" | "F"; nationalId?: string; confirmNotDuplicate?: string }, o: { passportRef?: string; noReuse?: boolean }) => Promise<{ patientKey: string }>;
type Matcher = (p: Principal, i: IdentityQuery & { workflow?: string }) => Promise<IdentityMatchResponse>;

/** Provider-side Kiorly Passport scan for Radiology: redeem a scanned code, poll the patient's approval, then (staff decision) link an existing patient or create a new one. */
export function passportApi(d: Deps, register: RegisterCore, match: Matcher) {
  const { db } = d;
  const fallback: MarketplacePassportClient = new MockMarketplacePassportClient();
  const client = () => d.passport?.client ?? fallback;
  const conn = () => d.passport?.conn() ?? null;
  const rec = (p: Principal, action: string, entityId: string, detail: Record<string, unknown>) => db.tenant(p.orgId, (c) => audit(c, p.orgId, p.userId, action, "patient", entityId, detail));

  async function matchFields(p: Principal, ref: string, f: PassportFields): Promise<{ match: IdentityMatchResponse; linkedPatientKey: string | null }> {
    const common = { phone: f.phone, dob: f.dob, sex: f.sex?.toUpperCase().startsWith("F") ? "F" : f.sex?.toUpperCase().startsWith("M") ? "M" : undefined, workflow: "standard" };
    const names = [f.name?.ar, f.name?.en].filter((x): x is string => !!x?.trim());
    const runs = await Promise.all((names.length ? names : [undefined]).map((name) => match(p, { ...common, ...(name ? { name } : {}) })));
    const best = new Map<string, IdentityMatchResponse["candidates"][number]>();
    for (const r of runs) for (const c of r.candidates) { const cur = best.get(c.patientKey); if (!cur || c.score > cur.score) best.set(c.patientKey, c); }
    const candidates = [...best.values()].sort((a, b) => b.score - a.score);
    const first = runs[0]!;
    const linked = await db.tenant(p.orgId, async (c) => (await c.query("select patient_key from patients where org_id=$1 and kiorex_passport_ref=$2", [p.orgId, ref])).rows[0]?.patient_key as string | undefined);
    return { match: { ...first, outcome: candidates[0]?.outcome ?? (first.outcome === "INSUFFICIENT_INFO" ? "INSUFFICIENT_INFO" : "NO_MATCH"), candidates }, linkedPatientKey: linked ?? null };
  }

  async function present(p: Principal, r: PassportResult) {
    if (r.kind === "PENDING") return { status: "PENDING_PATIENT_APPROVAL" as const, approvalId: r.approvalId, pollAfterSeconds: r.pollAfterSeconds, expiresAt: r.expiresAt ?? null };
    if (r.kind !== "GRANTED") { await rec(p, "PASSPORT_SCAN_OUTCOME", "scan", { outcome: r.kind }); return { status: r.kind }; }
    const { match: m, linkedPatientKey } = await matchFields(p, r.kiorexPatientRef, r.fields);
    await rec(p, "PASSPORT_SCAN_OUTCOME", "scan", { outcome: "GRANTED", fields: r.grantedFields, candidates: m.candidates.length, linked: !!linkedPatientKey });
    return {
      status: "GRANTED" as const, kiorexPatientRef: r.kiorexPatientRef, subjectKind: r.subjectKind, contactIsGuardian: r.contactIsGuardian,
      grantedFields: r.grantedFields, notGrantedFields: r.notGrantedFields, fields: r.fields, draft: draftFromFields(r.fields), linkedPatientKey, match: m,
    };
  }

  async function passportRedeem(p: Principal, token: string, requestedFields?: string[]) {
    requirePermission(p, "radiology.register");
    if (typeof token !== "string" || token.length < 10 || token.length > 4096) throw new DomainError("PASSPORT_TOKEN_INVALID", "not a Kiorly Passport code");
    const fields = (Array.isArray(requestedFields) && requestedFields.length ? requestedFields : [...PASSPORT_REQUEST_FIELDS]).filter((f) => (PASSPORT_REQUEST_FIELDS as readonly string[]).includes(f));
    let r: PassportResult;
    try { r = await client().redeem(p.orgId, conn(), { token, requestedFields: fields }); }
    catch (e) { await rec(p, "PASSPORT_SCAN_REFUSED", "scan", { code: e instanceof PassportClientError ? e.code : "ERROR" }); return mapPassportError(e); }
    return present(p, r);
  }

  async function passportApproval(p: Principal, id: string) {
    requirePermission(p, "radiology.register");
    let r: PassportResult;
    try { r = await client().approval(p.orgId, conn(), id); } catch (e) { return mapPassportError(e); }
    return present(p, r);
  }

  /** Staff decision after reviewing the candidates: LINK a patient or CREATE a new one. Never automatic, never a merge. */
  async function passportConfirm(p: Principal, i: { action: "LINK" | "CREATE"; kiorexPatientRef: string; patientKey?: string; draft?: { fullName: string; dob: string; phone?: string; sex?: "M" | "F"; nationalId?: string; confirmNotDuplicate?: string } }) {
    requirePermission(p, "radiology.register");
    if (!PASSPORT_REF_RE.test(String(i?.kiorexPatientRef ?? ""))) throw new DomainError("PASSPORT_REF_INVALID", "kiorexPatientRef is not valid");
    const taken = await db.tenant(p.orgId, async (c) => (await c.query("select patient_key from patients where org_id=$1 and kiorex_passport_ref=$2", [p.orgId, i.kiorexPatientRef])).rows[0]?.patient_key as string | undefined);
    if (i.action === "LINK") {
      if (!i.patientKey) throw new DomainError("PATIENT_KEY_REQUIRED", "patientKey is required to link");
      return db.tenant(p.orgId, async (c) => {
        const row = (await c.query("select patient_key, kiorex_passport_ref from patients where org_id=$1 and patient_key=$2 for update", [p.orgId, i.patientKey])).rows[0] as { patient_key: string; kiorex_passport_ref: string | null } | undefined;
        if (!row) throw new DomainError("NOT_FOUND", "patient");
        if (taken && taken !== row.patient_key) throw new DomainError("PASSPORT_REF_ALREADY_LINKED", `this Kiorly marketplace patient is already linked to another patient (${taken})`);
        if (row.kiorex_passport_ref && row.kiorex_passport_ref !== i.kiorexPatientRef) throw new DomainError("PATIENT_LINKED_TO_OTHER_PASSPORT", "this patient is already linked to a different Kiorly marketplace patient");
        if (!row.kiorex_passport_ref) { await c.query("update patients set kiorex_passport_ref=$3 where org_id=$1 and patient_key=$2", [p.orgId, i.patientKey, i.kiorexPatientRef]); await audit(c, p.orgId, p.userId, "PATIENT_PASSPORT_LINKED", "patient", row.patient_key, { via: "passport" }); }
        return { action: "LINK" as const, patientKey: row.patient_key, alreadyLinked: !!row.kiorex_passport_ref };
      });
    }
    if (taken) throw new DomainError("PASSPORT_REF_ALREADY_LINKED", `this Kiorly marketplace patient is already registered here (${taken}): open the existing record`);
    if (!i.draft?.fullName?.trim()) throw new DomainError("DRAFT_REQUIRED", "a name and date of birth are required to create a patient");
    const r = await register(p, i.draft, { passportRef: i.kiorexPatientRef, noReuse: true });
    return { action: "CREATE" as const, patientKey: r.patientKey };
  }

  return { passportRedeem, passportApproval, passportConfirm };
}
