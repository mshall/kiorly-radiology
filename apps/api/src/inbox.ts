import { createHash } from "node:crypto";
import { eventInbox, inboxRunner } from "@kiorly/engines";
import { DomainError, acceptAnnouncedReferral, safeEq } from "@kiorly/radiology-domain";
import { DomainError as VfError, PermanentError, SqlInboxStore, inboxApi as kvfInboxApi, parseInboundEnvelope } from "@kiorly/vertical-framework";
import type { InboundEnvelope } from "@kiorly/vertical-framework";
import type { ReferralRecord } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import { emit } from "./outbox.ts";
import type { Db, Tx } from "./db.ts";
import { flagOn } from "./pacs-integration.ts";
import type { Deps } from "./deps.ts";

/**
 * E46 Event and Messaging, inbound side. Idempotent consumer: a delivery is recorded by (organisation, source, eventId) in the same transaction as the handler's effect,
 * so a redelivery never applies twice and a crash never leaves an effect without its record. A failing handler is retried with full-jitter backoff and then dead-lettered;
 * only an audited, permissioned replay revives a dead event. A malformed event is a permanent failure (dead at once: retrying cannot fix it).
 * The state machine (dedupe, backoff, retry, dead letter, replay) is the shared engine @kiorly/engines inboxRunner; this file holds only the Postgres store adapter, the permission and flag gates, and the referral handlers.
 * Off until the organisation enables the launch-locked flag `radiology.inbound_inbox` with gate evidence.
 */
export const FLAG_INBOX = "radiology.inbound_inbox";
/** A malformed or impossible event: dead-lettered at once (S24 merge: the KVF class, so the shared inbox API recognises it). */
export { PermanentError };
export type Envelope = InboundEnvelope;
export type Outcome = inboxRunner.InboxOutcome | "IGNORED_NO_CONSUMER";
type Handler = (c: Tx, orgId: string, source: string, e: Envelope, now: string) => Promise<void>;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const s = (v: unknown, name: string, max = 200): string => { if (typeof v === "string" && v.trim() && v.length <= max) return v; throw new PermanentError(`${name} is missing or not text up to ${max} characters`); };
const n = (v: unknown, name: string): number => { if (typeof v === "number" && Number.isInteger(v) && v >= 1) return v; throw new PermanentError(`${name} must be a positive integer`); };
const when = (v: unknown, name: string): string => { const t = s(v, name, 40); if (Number.isNaN(Date.parse(t))) throw new PermanentError(`${name} is not a date`); return new Date(t).toISOString(); };
/** The consent token is a credential: only its hash is ever stored (a stored envelope carries consentTokenHash instead). */
const consentHash = (d: Record<string, unknown>): string => (d.consentToken !== undefined ? sha(s(d.consentToken, "consentToken", 4000)) : s(d.consentTokenHash, "consentToken", 128));
export const redact = (e: Envelope): Envelope => { const { consentToken, ...rest } = e.data as Record<string, unknown>; return { ...e, data: consentToken === undefined ? rest : { ...rest, consentTokenHash: sha(String(consentToken)) } }; };
const baseId = (referralId: string) => referralId.replace(/:v\d+$/, "");
const MODALITIES = ["XR", "US", "CT", "MR", "MG", "DX", "NM", "PT", "FL", "BMD", "OPG", "CBCT", "CEPH", "OTHER"], PRIORITIES = ["ROUTINE", "URGENT", "STAT"];
const oneOf = (v: unknown, name: string, list: string[]) => { const t = s(v, name, 20); if (!list.includes(t)) throw new PermanentError(`${name} is not one of ${list.join(", ")}`); return t; };

const TOMBSTONES = ["CANCELLED", "CONSENT_REVOKED"];
/**
 * Purposes whose revocation does not touch clinical sharing (the patient withdrew marketing or analytics only). Every other purpose, including an unknown one,
 * stops announced referrals and shares to others for that patient: fail closed. The patient's own access to their released reports is never removed here.
 */
export const NON_CLINICAL_PURPOSES = ["MARKETING", "ANALYTICS", "NEWSLETTER", "PROMOTIONS"];

/** E18: the consumer of the Clinic's RadiologyReferralIssued / Superseded / Cancelled (contract 1.19.0). Out-of-order and repeated deliveries converge: a cancellation is a tombstone that a late "issued" never revives, and an older version never overwrites a newer one. */
export const HANDLERS: Record<string, Handler> = {
  async RadiologyReferralIssued(c, orgId, source, e, now) {
    const d = e.data; const id = baseId(s(d.referralId, "referralId")); const version = n(d.version, "version");
    const cur = (await c.query("select version, status from referral_intake where org_id=$1 and source=$2 and referral_id=$3 for update", [orgId, source, id])).rows[0];
    if (cur && (TOMBSTONES.includes(cur.status) || Number(cur.version) >= version)) return; // cancelled or consent-revoked stays so; a stale or repeated version changes nothing
    const vals = [oneOf(d.modality, "modality", MODALITIES), oneOf(d.priority, "priority", PRIORITIES), when(d.validUntil, "validUntil"), s(d.digestSha256, "digestSha256", 128), oneOf(d.trustLevel, "trustLevel", ["PLATFORM_ATTESTED"]), consentHash(d), s(d.patientRef, "patientRef")];
    await c.query(`insert into referral_intake(org_id,source,referral_id,version,status,modality,priority,valid_until,digest_sha256,trust_level,consent_token_hash,patient_ref,updated_at) values($1,$2,$3,$4,'RECEIVED',$5,$6,$7,$8,$9,$10,$11,$12)
      on conflict (org_id,source,referral_id) do update set version=$4, status='RECEIVED', modality=$5, priority=$6, valid_until=$7, digest_sha256=$8, trust_level=$9, consent_token_hash=$10, patient_ref=$11, updated_at=$12`, [orgId, source, id, version, ...vals, now]);
  },
  async RadiologyReferralSuperseded(c, orgId, source, e, now) {
    const d = e.data; const id = baseId(s(d.referralId, "referralId")); const version = n(d.version, "version"); n(d.supersededByVersion, "supersededByVersion");
    const cur = (await c.query("select version, status from referral_intake where org_id=$1 and source=$2 and referral_id=$3 for update", [orgId, source, id])).rows[0];
    if (cur && (Number(cur.version) > version || TOMBSTONES.includes(cur.status))) return; // the newer version (or a cancellation / revocation) already arrived
    await c.query(`insert into referral_intake(org_id,source,referral_id,version,status,updated_at) values($1,$2,$3,$4,'SUPERSEDED',$5) on conflict (org_id,source,referral_id) do update set status='SUPERSEDED', version=$4, updated_at=$5`, [orgId, source, id, version, now]);
  },
  async RadiologyReferralCancelled(c, orgId, source, e, now) {
    const d = e.data; const id = baseId(s(d.referralId, "referralId")); const version = n(d.version, "version");
    const reason = d.reasonCode === undefined ? null : oneOf(d.reasonCode, "reasonCode", ["ISSUED_IN_ERROR", "CLINICAL_CHANGE", "PATIENT_REQUEST", "DUPLICATE", "OTHER"]); when(d.cancelledAt, "cancelledAt");
    await c.query(`insert into referral_intake(org_id,source,referral_id,version,status,cancel_reason,updated_at) values($1,$2,$3,$4,'CANCELLED',$5,$6)
      on conflict (org_id,source,referral_id) do update set status='CANCELLED', version=greatest(referral_intake.version,$4), cancel_reason=$5, updated_at=$6`, [orgId, source, id, version, reason, now]);
  },
  /**
   * ADR-102 / G-P1-07 (contracts 1.21.0): a Clinic merge of two patients. Referrals announced for the merged patient follow the survivor, so a later cancellation,
   * supersession or consent revocation for the survivor reaches them. Radiology's own patients are untouched (the Clinic's registry is never mirrored here).
   */
  async PatientIdentityMerged(c, orgId, source, e, now) {
    const d = e.data; const survivor = s(d.survivorPatientId, "survivorPatientId", 128); const merged = s(d.mergedPatientId, "mergedPatientId", 128); s(d.mergeId, "mergeId", 128);
    if (survivor === merged) throw new PermanentError("survivorPatientId equals mergedPatientId");
    const r = await c.query("update referral_intake set patient_ref=$3, updated_at=$4 where org_id=$1 and patient_ref=$2", [orgId, merged, survivor, now]);
    await audit(c, orgId, `inbox:${source}`, "PATIENT_MERGE_APPLIED", "patient_identity", sha(merged).slice(0, 16), { referralsMoved: r.rowCount ?? 0 });
  },
  /**
   * ADR-102 (contracts 1.21.0): a consent grant is recorded but never revives a referral stopped by an earlier revocation (fail-safe: the issuing Clinic re-issues
   * the referral if it is still needed). Nothing else changes.
   */
  async PatientConsentGranted(c, orgId, source, e) {
    const d = e.data; const patientId = s(d.patientId, "patientId", 128); s(d.consentId, "consentId", 128); const purpose = s(d.purposeCode, "purposeCode", 64);
    await audit(c, orgId, `inbox:${source}`, "CONSENT_GRANTED_NOTED", "patient_consent", sha(patientId).slice(0, 16), { purposeCode: purpose });
  },
  /** contracts 1.21.0 PatientConsentRevoked (G-P0-02 consumer side). `patientId` is matched against the referral's patientRef (announced referrals), the patient's Kiorly reference (shares and referrer portal links of that patient's referrals). */
  async PatientConsentRevoked(c, orgId, source, e, now) {
    const d = e.data; const patientId = s(d.patientId, "patientId", 128); const purpose = s(d.purposeCode, "purposeCode", 64); s(d.consentId, "consentId", 128);
    if (NON_CLINICAL_PURPOSES.includes(purpose.toUpperCase())) return;
    const refs = await c.query("update referral_intake set status='CONSENT_REVOKED', updated_at=$3 where org_id=$1 and patient_ref=$2 and status='RECEIVED' returning source, referral_id", [orgId, patientId, now]);
    const shares = await c.query(`update report_shares s set revoked_at=now() from reports r, exams x, patients p
      where s.org_id=$1 and s.revoked_at is null and s.audience in ('REFERRER','THIRD_PARTY') and r.id=s.report_id and x.id=r.exam_id and p.org_id=x.org_id and p.patient_key=x.patient_key and p.kiorly_passport_ref=$2 returning s.id`, [orgId, patientId]);
    // the referrer portal links of that patient's referrals end with the consent: the link credential alone must not keep serving a withdrawn referral
    // (referrals.record is the ReferralRecord: record->'document'->>'patientKey' is the local patients.patient_key, the same join the referrer portal derives from)
    const links = await c.query(`update referrer_links l set revoked_at=$3 from referrals rf, patients p
      where l.org_id=$1 and l.revoked_at is null and rf.id=l.referral_id and rf.claimed_org_id=$1 and p.org_id=$1 and p.patient_key=rf.record->'document'->>'patientKey' and p.kiorly_passport_ref=$2 returning l.link_id`, [orgId, patientId, now]);
    // an intake that was never announced is recorded as revoked, so a late "issued" for this patient cannot create a usable announcement
    await audit(c, orgId, `inbox:${source}`, "CONSENT_REVOKED_APPLIED", "patient_consent", sha(patientId).slice(0, 16), { purposeCode: purpose, referralsStopped: refs.rowCount ?? 0, sharesRevoked: shares.rowCount ?? 0, referrerLinksRevoked: links.rowCount ?? 0 });
  },
};

/**
 * True when the local referral was accepted from an announced referral version that has since been cancelled, superseded or had its consent revoked.
 * Checked at booking and at examination start: work already performed is unaffected, work not started stops.
 */
export async function referralWithdrawn(c: Tx, localReferralId: string): Promise<boolean> {
  const r = (await c.query("select l.version as accepted, i.version, i.status from referral_intake_links l join referral_intake i on i.org_id=l.org_id and i.source=l.source and i.referral_id=l.referral_id where l.local_referral_id=$1", [localReferralId])).rows[0];
  return !!r && (r.status !== "RECEIVED" || Number(r.version) !== Number(r.accepted));
}


/** Storage port of the shared runner over inbound_events: the shared SQL adapter (@kiorly/vertical-framework SqlInboxStore). The consumer is the source system. */
export class PgInboxStore extends SqlInboxStore<Tx> implements inboxRunner.InboxStore<Tx> {
  static consumer = (_orgId: string, source: string) => source;
}

export function inboxApi(d: Deps, opts: { random?: () => number; handlers?: Record<string, Handler> } = {}) {
  const { db } = d; const handlers = opts.handlers ?? HANDLERS; const store = new PgInboxStore(db); const clock = () => new Date(d.now());
  const runner = new inboxRunner.InboxRunner<Tx>(store, { retry: eventInbox.defaultRetry(opts.random ?? Math.random), now: clock });

  // S24 merge (KVF 1.8 inbox-api): delivery, listing, audited replay and the retry tick are the shared implementation (Dental uses the same);
  // Radiology keeps its handler table, its consent-token redaction, its permissions and its flag.
  const shared = kvfInboxApi<Principal, Tx>({
    db, now: d.now, store, runner: runner as never, handlers: handlers as never,
    who: (p) => ({ orgId: p.orgId, userId: p.userId, isService: p.role === "SERVICE" }),
    canDeliver: (p) => (p.permissions ?? []).includes("radiology.inbox.deliver"),
    canReplay: (p) => (p.permissions ?? []).includes("radiology.inbox.replay"),
    flagOn: (c, orgId) => flagOn(c, orgId, FLAG_INBOX), flagKey: FLAG_INBOX,
    audit: (c, orgId, actor, action, entity, id, detail) => audit(c, orgId, actor, action, entity, id, detail),
    redact, consumer: PgInboxStore.consumer,
  });
  // KVF errors become Radiology's DomainError (the HTTP layer maps its own class to the status codes)
  const conv = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => { try { return await fn(...a); } catch (e) { if (e instanceof VfError) throw Object.assign(new DomainError(e.code as never, e.message), (e as { details?: unknown }).details ? { details: (e as { details?: unknown }).details } : {}); throw e; } };
  const deliver = conv(shared.deliverInbound), listInbound = conv(shared.listInbound), replay = conv(shared.replayInbound), inboxTick = shared.inboxTick;
  void parseInboundEnvelope;

  async function listReferralIntake(p: Principal, status?: string) {
    requirePermission(p, "radiology.register");
    if (status && !["RECEIVED", "CANCELLED", "SUPERSEDED", "CONSENT_REVOKED"].includes(status)) throw new DomainError("INVALID_INPUT", "unknown status");
    return db.tenant(p.orgId, async (c) => (await c.query(`select i.source, i.referral_id, i.version, i.status, i.modality, i.priority, i.valid_until, i.trust_level, i.cancel_reason, i.first_seen_at, i.updated_at,
      (select l.local_referral_id from referral_intake_links l where l.org_id=i.org_id and l.source=i.source and l.referral_id=i.referral_id order by l.version desc limit 1) as local_referral_id
      from referral_intake i where ($1::text is null or i.status=$1) order by i.updated_at desc limit 200`, [status ?? null])).rows);
  }

  /**
   * Turns an announced referral into a local, bookable referral. The patient (or the reception on their behalf) presents the consent token the issuer gave them:
   * only its hash is stored, so a match proves the patient chose this centre. The local record is MANUALLY_CONFIRMED with the method recorded: the centre never
   * upgrades a platform announcement to its own DIGITAL_ATTESTED level. Idempotent per announced version.
   */
  async function acceptReferralIntake(p: Principal, i: { source?: unknown; referralId?: unknown; patientKey?: unknown; consentToken?: unknown; procedureCode?: unknown; bodyRegion?: unknown }) {
    requirePermission(p, "radiology.register");
    const bad = new DomainError("REFERRAL_NOT_VALID", "referral could not be verified");
    const source = typeof i.source === "string" ? i.source : ""; const rid = typeof i.referralId === "string" ? baseId(i.referralId) : "";
    const patientKey = typeof i.patientKey === "string" ? i.patientKey : ""; const token = typeof i.consentToken === "string" ? i.consentToken : "";
    const procedureCode = typeof i.procedureCode === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(i.procedureCode) ? i.procedureCode : null;
    const bodyRegion = typeof i.bodyRegion === "string" && /^[A-Z_]{2,30}$/.test(i.bodyRegion) ? i.bodyRegion : null;
    if (!procedureCode || !bodyRegion) throw new DomainError("INVALID_INPUT", "procedureCode and bodyRegion are required");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const it = (await c.query("select * from referral_intake where org_id=$1 and source=$2 and referral_id=$3 for update", [p.orgId, source, rid])).rows[0];
      if (!it) throw bad;
      if (it.status !== "RECEIVED") throw new DomainError("REFERRAL_WITHDRAWN", "the issuer cancelled or replaced this referral, or the patient withdrew consent");
      if (!token || !it.consent_token_hash || !safeEq(sha(token), it.consent_token_hash)) throw bad;
      if (!it.valid_until || Date.parse(it.valid_until) <= Date.parse(now)) throw bad;
      const existing = (await c.query("select local_referral_id from referral_intake_links where org_id=$1 and source=$2 and referral_id=$3 and version=$4", [p.orgId, source, rid, it.version])).rows[0];
      const localId = existing?.local_referral_id ?? `kx-${source}-${rid}-v${it.version}`.slice(0, 120);
      if (!existing) {
        if (!(await c.query("select 1 from patients where patient_key=$1", [patientKey])).rowCount) throw new DomainError("NOT_FOUND", "patient");
        const doc = { referralId: localId, version: 1, patientKey, source: "KIORLY_CLINIC" as const, referrer: null, priority: it.priority, createdAt: now, expiresAt: new Date(it.valid_until).toISOString(),
          clinicalIndication: "Not carried by the announcement: read the issuing clinic's referral", items: [{ itemId: "i1", modality: it.modality, procedureCode, bodyRegion, fulfilledByExamIds: [] as string[] }] };
        const rec: ReferralRecord = acceptAnnouncedReferral(doc, p.userId, "CONTRACT_INTAKE_CONSENT_TOKEN", now);
        await c.query("insert into referrals(id,issuer_org_id,claimed_org_id,reference_hash,version,trust,state,state_version,applied_keys,history,record) values($1,$2,$3,null,$4,$5,$6,$7,$8,$9,$10)",
          [localId, p.orgId, p.orgId, 1, rec.trust, rec.status.state, rec.status.version, JSON.stringify(rec.status.appliedKeys), JSON.stringify(rec.status.history), JSON.stringify(rec)]);
        await c.query("insert into referral_intake_links(org_id,source,referral_id,version,local_referral_id,accepted_by) values($1,$2,$3,$4,$5,$6)", [p.orgId, source, rid, it.version, localId, p.userId]);
        await audit(c, p.orgId, p.userId, "REFERRAL_INTAKE_ACCEPTED", "referral", localId, { source, version: it.version });
        await emit(c, p.orgId, "RadiologyReferralVerified", { referralId: localId, trust: rec.trust }, `RadiologyReferralVerified:${localId}:${p.orgId}`, now);
      }
      return { referralId: localId as string, trust: "MANUALLY_CONFIRMED" as const, modality: it.modality as string, version: Number(it.version) };
    });
  }
  return { deliverInbound: deliver, listInbound, replayInbound: replay, inboxTick, listReferralIntake, acceptReferralIntake };
}
