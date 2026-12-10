import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  DEFAULT_ONBOARDING_POLICIES, assessCompleteness, decodeEgyptianNationalId, getCountryAdapter, hasArabicLetters, hasSufficientInfo, maskName, matchRecords,
  normalizeArabicName, normalizePhone, rankCandidates, tokenizeName, transliterationKeys,
  type MatchOutcome, type MatchReason, type PatientRecord, type RequirementField,
} from "@kiorex/patient-identity";
import { DomainError } from "@kiorly/radiology-domain";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import type { Deps } from "./deps.ts";

/**
 * Patient identity for the radiology-local registry (@kiorex/patient-identity 0.1.0). Radiology keeps `patient_key`, `dob` and `phone_hash`;
 * this file decides whether an inbound person may be attached to an EXISTING patient. Rule (never weaker):
 *   1. externalPatientKey equality (and the same date of birth)                          -> reuse
 *   2. national-id blind index equality with no date-of-birth / sex conflict             -> reuse
 *   3. same phone AND the same full name AND the same date of birth, no sex conflict     -> reuse
 *   otherwise a NEW patient; if the phone matched someone else the audit row SHARED_PHONE_NEW_RECORD is written.
 * A phone-only or name-only coincidence never attaches. The older dob + phone "possible duplicate" stop (DUPLICATE_SUSPECTED) is kept.
 */

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const digitsOnly = (s: string) => s.replace(/[^0-9]/g, "");
const SENTINEL_MOBILE = "+200000000000"; // never a valid Egyptian mobile: forces "disagree" for a stored phone hash that differs
const SENTINEL_NID = "99999999999999";   // century digit 9 can never equal a validated Egyptian National ID

/** Egyptian National ID: format and structure only (NOT government verification). Canonical 14 digits, or NATIONAL_ID_INVALID (HTTP 400). */
export function validateNationalIdOrThrow(raw: string): { nid: string; birthDate: string | null; sex: "M" | "F" | null } {
  const now = new Date();
  const v = getCountryAdapter("EG")!.validateDocument("NATIONAL_ID", raw, { now });
  if (!v.valid || !v.normalized) throw new DomainError("NATIONAL_ID_INVALID", `not a valid Egyptian National ID (${v.errors.join(",")})`);
  const d = decodeEgyptianNationalId(v.normalized, { now });
  return { nid: v.normalized, birthDate: d.birthDate, sex: d.sex === "male" ? "M" : d.sex === "female" ? "F" : null };
}

/** Digit forms a stored phone hash may have been computed from (new rows use the canonical 20XXXXXXXXXX form; older rows what was typed). */
export function phoneDigitVariants(raw?: string | null): string[] {
  if (!raw) return [];
  const typed = digitsOnly(raw);
  const r = normalizePhone(raw, "EG");
  if (!r.valid || !r.e164) return typed ? [typed] : [];
  const e = r.e164.slice(1), national = e.slice(2);
  return [...new Set([e, `0${national}`, national, `00${e}`, typed])];
}
export const canonicalPhoneDigits = (raw: string): string => { const r = normalizePhone(raw, "EG"); return r.valid && r.e164 ? r.e164.slice(1) : digitsOnly(raw); };
export const phoneHashFor = (orgCode: string, digits: string) => sha(`${orgCode}:${digits}`);
/** RM_IDENTITY_KEY is usable when it is 16+ characters. */
export const identityKeyUsable = (key: string | undefined): boolean => !!key && key.length >= 16;
/**
 * Safe boot: in production a missing or short RM_IDENTITY_KEY never stops the service; it switches the identity feature off (the /v1/patients/identity/* routes answer 503 IDENTITY_NOT_CONFIGURED,
 * and a National ID is refused with 503 NATIONAL_ID_NOT_CONFIGURED). Outside production the routes stay on (the key is only needed to store a National ID). Never reads or prints the key value.
 */
export const identityFeatureEnabled = (env: Record<string, string | undefined>): boolean => env.NODE_ENV !== "production" || identityKeyUsable(env.RM_IDENTITY_KEY);

/** HMAC blind index of a validated National ID (needs the configured identity key; never stores or logs the number). */
export function nidHashFor(key: string | undefined, orgCode: string, nid: string): string {
  if (!key || key.length < 16) throw new DomainError("NATIONAL_ID_NOT_CONFIGURED", "national id storage needs RM_IDENTITY_KEY (16+ characters)");
  return createHmac("sha256", key).update(`kx-rm-nid:${orgCode}:${nid}`).digest("hex");
}

/** "Agreeing full name": two or more tokens, same script, every token equal after the engine's normalisation. Near misses (twins, siblings) are NOT the same name. */
export function sameFullName(a?: string | null, b?: string | null): boolean {
  if (!a?.trim() || !b?.trim()) return false;
  const ar = hasArabicLetters(a), br = hasArabicLetters(b);
  if (ar !== br) return false;
  const ta = ar ? tokenizeName(normalizeArabicName(a, { stripPrefixes: true })) : transliterationKeys(a);
  const tb = br ? tokenizeName(normalizeArabicName(b, { stripPrefixes: true })) : transliterationKeys(b);
  return ta.length >= 2 && ta.length === tb.length && ta.every((x, i) => x === tb[i]);
}

export interface PatientRow { patient_key: string; full_name: string; dob: Date | string; sex: string | null; phone_hash: string | null; national_id_hash: string | null; national_id_last4: string | null }
const dobIso = (d: Date | string) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const sexOf = (s?: string | null): PatientRecord["sex"] => (s === "M" ? "male" : s === "F" ? "female" : undefined);

export interface IdentityQuery { name?: string; phone?: string; dob?: string; sex?: string; nationalId?: string; patientKey?: string }

/** True when stored and incoming date of birth or sex contradict each other. Missing data never conflicts. */
export function demographicsConflict(p: Pick<PatientRow, "dob" | "sex">, q: { dob?: string; sex?: string }, nid?: { birthDate: string | null; sex: "M" | "F" | null } | null): boolean {
  const qDob = q.dob?.slice(0, 10) ?? nid?.birthDate ?? undefined;
  const qSex = q.sex ?? nid?.sex ?? undefined;
  if (qDob && dobIso(p.dob) !== qDob) return true;
  if (qSex && p.sex && p.sex !== qSex) return true;
  return false;
}

export function queryRecord(q: IdentityQuery, nid?: { nid: string } | null): PatientRecord {
  const name = q.name?.trim();
  const phone = q.phone ? normalizePhone(q.phone, "EG") : null;
  return {
    id: "query",
    ...(name ? (hasArabicLetters(name) ? { nameAr: name } : { nameEn: name }) : {}),
    ...(phone?.valid && phone.e164 ? { mobileE164: phone.e164 } : {}),
    ...(q.dob ? { dob: q.dob.slice(0, 10) } : {}),
    ...(sexOf(q.sex) ? { sex: sexOf(q.sex) } : {}),
    ...(nid ? { nationalId: nid.nid, nationalIdCountry: "EG" } : {}),
    ...(q.patientKey ? { externalIds: [{ system: "patient_key", value: q.patientKey }] } : {}),
  };
}

/** Only hashes are stored: an equal hash means an equal number / phone, a different one means a different one. */
export function candidateRecord(r: PatientRow, probe: { phoneHashes: string[]; mobile?: string; nidHash?: string | null; nid?: string }): PatientRecord {
  const phoneEqual = !!r.phone_hash && probe.phoneHashes.includes(r.phone_hash);
  return {
    id: r.patient_key,
    ...(r.full_name ? (hasArabicLetters(r.full_name) ? { nameAr: r.full_name } : { nameEn: r.full_name }) : {}),
    ...(probe.mobile && r.phone_hash ? { mobileE164: phoneEqual ? probe.mobile : SENTINEL_MOBILE } : {}),
    dob: dobIso(r.dob),
    ...(sexOf(r.sex) ? { sex: sexOf(r.sex) } : {}),
    ...(r.national_id_hash ? { nationalId: probe.nidHash && probe.nid && probe.nidHash === r.national_id_hash ? probe.nid : SENTINEL_NID, nationalIdCountry: "EG" } : {}),
    externalIds: [{ system: "patient_key", value: r.patient_key }],
  };
}

export interface IdentityMatchResponse {
  outcome: MatchOutcome;
  candidates: Array<{ patientKey: string; outcome: MatchOutcome; score: number; reasons: MatchReason[]; birthYear: number; masked: { name: string | null; nationalId: string | null } }>;
  completeness: { level: string; blocking: boolean; provisional: boolean; missingRequired: RequirementField[] };
}

export interface ResolveResult { reuse: PatientRow | null; reusedBy?: "EXTERNAL_ID" | "NATIONAL_ID" | "PHONE_NAME_DOB"; samePhone: PatientRow[] }

const COLS = "patient_key, full_name, dob::text as dob, sex, phone_hash, national_id_hash, national_id_last4";

export function identityApi(d: Deps) {
  const { db } = d;
  const orgCodeOf = async (c: Tx, orgId: string) => (await c.query("select org_code from organizations where id=$1", [orgId])).rows[0].org_code as string;

  /** Applies the reuse rule inside the caller's transaction. Does not insert. */
  async function resolveExisting(c: Tx, orgId: string, orgCode: string, i: { fullName: string; dob: string; phone?: string; sex?: string; externalPatientKey?: string }, nid: ReturnType<typeof validateNationalIdOrThrow> | null): Promise<ResolveResult> {
    if (i.externalPatientKey) {
      const byKey = (await c.query(`select ${COLS} from patients where org_id=$1 and patient_key=$2`, [orgId, i.externalPatientKey])).rows[0] as PatientRow | undefined;
      if (byKey) {
        if (dobIso(byKey.dob) !== i.dob.slice(0, 10)) throw new DomainError("EXTERNAL_KEY_CONFLICT", "this patient key is registered with a different date of birth");
        return { reuse: byKey, reusedBy: "EXTERNAL_ID", samePhone: [] };
      }
    }
    if (nid) {
      const h = nidHashFor(d.identityKey, orgCode, nid.nid);
      const rows = (await c.query(`select ${COLS} from patients where org_id=$1 and national_id_hash=$2 order by created_at limit 5`, [orgId, h])).rows as PatientRow[];
      const ok = rows.find((r) => !demographicsConflict(r, { dob: i.dob, sex: i.sex }, nid));
      if (ok) return { reuse: ok, reusedBy: "NATIONAL_ID", samePhone: [] };
    }
    const hashes = phoneDigitVariants(i.phone).map((x) => phoneHashFor(orgCode, x));
    const samePhone = hashes.length ? (await c.query(`select ${COLS} from patients where org_id=$1 and phone_hash = any($2) order by created_at limit 50`, [orgId, hashes])).rows as PatientRow[] : [];
    for (const r of samePhone) {
      if (sameFullName(i.fullName, r.full_name) && dobIso(r.dob) === i.dob.slice(0, 10) && !demographicsConflict(r, { dob: i.dob, sex: i.sex }, nid)) return { reuse: r, reusedBy: "PHONE_NAME_DOB", samePhone: [] };
    }
    return { reuse: null, samePhone };
  }

  async function auditSharedPhone(c: Tx, p: Principal, newKey: string, sharedWith: PatientRow[], via: string) {
    if (!sharedWith.length) return;
    await audit(c, p.orgId, p.userId, "SHARED_PHONE_NEW_RECORD", "patient", newKey, { via, sharedWithCount: sharedWith.length, sharedWith: sharedWith.slice(0, 10).map((x) => x.patient_key) });
  }

  /** Possible existing patients for the booking-intake form: organisation scoped, indexed, ranked by the shared engine, identifiers masked. */
  async function matchPatients(p: Principal, i: IdentityQuery & { workflow?: string }): Promise<IdentityMatchResponse> {
    requirePermission(p, "radiology.register");
    const nid = i.nationalId ? validateNationalIdOrThrow(i.nationalId) : null;
    if (i.dob && !/^\d{4}-\d{2}-\d{2}$/.test(i.dob)) throw new DomainError("DOB_INVALID", "dob must be YYYY-MM-DD");
    const rec = queryRecord(i, nid);
    const sufficient = hasSufficientInfo(rec);
    return db.tenant(p.orgId, async (c) => {
      const orgCode = await orgCodeOf(c, p.orgId);
      const phoneHashes = phoneDigitVariants(i.phone).map((x) => phoneHashFor(orgCode, x));
      const nidHash = nid ? nidHashFor(d.identityKey, orgCode, nid.nid) : null;
      const first = i.name?.trim().split(/\s+/)[0]?.toLowerCase();
      const prefix = first && first.length >= 2 ? `${first.replace(/[\\%_]/g, "\\$&")}%` : null;
      let rows: PatientRow[] = [];
      if (sufficient && (phoneHashes.length || nidHash || i.patientKey || prefix)) {
        rows = (await c.query(
          `select ${COLS} from patients where org_id=$1 and (phone_hash = any($2) or ($3::text is not null and national_id_hash = $3) or ($4::text is not null and patient_key = $4) or ($5::text is not null and lower(full_name) like $5)) order by created_at limit 50`,
          [p.orgId, phoneHashes, nidHash, i.patientKey ?? null, prefix])).rows as PatientRow[];
      }
      const mobile = i.phone ? normalizePhone(i.phone, "EG") : null;
      const probe = { phoneHashes, mobile: mobile?.valid && mobile.e164 ? mobile.e164 : undefined, nidHash, nid: nid?.nid };
      const ranked = rankCandidates(rec, rows.map((r) => candidateRecord(r, probe)), undefined, { now: new Date() }).filter((r) => r.outcome !== "NO_MATCH");
      const byKey = new Map(rows.map((r) => [r.patient_key, r]));
      const candidates = ranked.slice(0, 50).map((r) => {
        const row = byKey.get(r.candidateId)!;
        return { patientKey: row.patient_key, outcome: r.outcome, score: r.score, reasons: r.reasons, birthYear: Number(dobIso(row.dob).slice(0, 4)), masked: { name: maskName(row.full_name), nationalId: row.national_id_last4 ? `${"*".repeat(10)}${row.national_id_last4}` : null } };
      });
      const outcome: MatchOutcome = !sufficient ? "INSUFFICIENT_INFO" : candidates[0]?.outcome ?? "NO_MATCH";
      const a = assessCompleteness(rec, DEFAULT_ONBOARDING_POLICIES.radiology, i.workflow);
      await audit(c, p.orgId, p.userId, "PATIENT_IDENTITY_MATCH", "patient", "match", { outcome, candidates: candidates.length });
      return { outcome, candidates, completeness: { level: a.level, blocking: a.blocking, provisional: a.provisional, missingRequired: a.missingRequired } };
    });
  }

  return { matchPatients, resolveExisting, auditSharedPhone, orgCodeOf, newPatientKey: () => `pk_${randomUUID()}` };
}
