import { createHash } from "node:crypto";
import { eventInbox, inboxRunner } from "@kiorex/engines";
import { DomainError, acceptAnnouncedReferral, safeEq } from "@kiorly/radiology-domain";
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
 * The state machine (dedupe, backoff, retry, dead letter, replay) is the shared engine @kiorex/engines inboxRunner; this file holds only the Postgres store adapter, the permission and flag gates, and the referral handlers.
 * Off until the organisation enables the launch-locked flag `radiology.inbound_inbox` with gate evidence.
 */
export const FLAG_INBOX = "radiology.inbound_inbox";
export class PermanentError extends Error {}
export interface Envelope { eventId: string; type: string; aggregateType: string; aggregateId: string; occurredAt: string; data: Record<string, unknown> }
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
  /** contracts 1.21.0 PatientConsentRevoked (G-P0-02 consumer side). `patientId` is matched against the referral's patientRef (announced referrals) and the patient's Kiorex reference (shares). */
  async PatientConsentRevoked(c, orgId, source, e, now) {
    const d = e.data; const patientId = s(d.patientId, "patientId", 128); const purpose = s(d.purposeCode, "purposeCode", 64); s(d.consentId, "consentId", 128);
    if (NON_CLINICAL_PURPOSES.includes(purpose.toUpperCase())) return;
    const refs = await c.query("update referral_intake set status='CONSENT_REVOKED', updated_at=$3 where org_id=$1 and patient_ref=$2 and status='RECEIVED' returning source, referral_id", [orgId, patientId, now]);
    const shares = await c.query(`update report_shares s set revoked_at=now() from reports r, exams x, patients p
      where s.org_id=$1 and s.revoked_at is null and s.audience in ('REFERRER','THIRD_PARTY') and r.id=s.report_id and x.id=r.exam_id and p.org_id=x.org_id and p.patient_key=x.patient_key and p.kiorex_passport_ref=$2 returning s.id`, [orgId, patientId]);
    // an intake that was never announced is recorded as revoked, so a late "issued" for this patient cannot create a usable announcement
    await audit(c, orgId, `inbox:${source}`, "CONSENT_REVOKED_APPLIED", "patient_consent", sha(patientId).slice(0, 16), { purposeCode: purpose, referralsStopped: refs.rowCount ?? 0, sharesRevoked: shares.rowCount ?? 0 });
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


function parseEnvelope(v: unknown): Envelope {
  if (!v || typeof v !== "object") throw new DomainError("INVALID_INPUT", "an event envelope is required");
  const e = v as Record<string, unknown>;
  for (const k of ["eventId", "type", "aggregateType", "aggregateId", "occurredAt"]) if (typeof e[k] !== "string" || !(e[k] as string).trim() || (e[k] as string).length > 200) throw new DomainError("INVALID_INPUT", `${k} is required`);
  if (!e.data || typeof e.data !== "object" || Array.isArray(e.data)) throw new DomainError("INVALID_INPUT", "data must be an object");
  return e as unknown as Envelope;
}

/** Storage port of the shared runner over inbound_events. The consumer is the source system; the key is (organisation, source, eventId). */
export class PgInboxStore implements inboxRunner.InboxStore<Tx> {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }
  static consumer = (_orgId: string, source: string) => source;
  private rec = (r: Record<string, any>, consumer: string): inboxRunner.InboxRecord => ({ orgId: r.org_id, consumer, eventId: r.event_id, eventType: r.event_type, state: r.state, attempts: Number(r.attempts), nextAttemptAt: new Date(r.next_attempt_at), lastError: r.last_error, payload: r.payload });
  async find(orgId: string, consumer: string, eventId: string) {
    const source = consumer;
    const r = (await this.db.tenant(orgId, (c) => c.query("select * from inbound_events where org_id=$1 and source=$2 and event_id=$3 and state in ('PROCESSED','FAILED','DEAD')", [orgId, source, eventId]))).rows[0];
    return r ? this.rec(r, consumer) : null;
  }
  async save(r: inboxRunner.InboxRecord) {
    const orgId = r.orgId, source = r.consumer;
    await this.db.tenant(orgId, (c) => c.query(`insert into inbound_events(org_id,source,event_id,event_type,state,attempts,next_attempt_at,last_error,payload) values($1,$2,$3,$4,$5,$6,$7,$8,$9)
      on conflict (org_id,source,event_id) do update set state=$5, attempts=$6, next_attempt_at=$7, last_error=$8`, [orgId, source, r.eventId, r.eventType, r.state, r.attempts, r.nextAttemptAt, r.lastError, JSON.stringify(r.payload)]));
  }
  async applyOnce(e: inboxRunner.InboxEventIn, prev: inboxRunner.InboxRecord | null, attempts: number, handler: (tx: Tx) => Promise<unknown>) {
    const orgId = e.orgId, source = e.consumer;
    return this.db.tenant(orgId, async (c) => {
      const claimed = prev
        ? await c.query("update inbound_events set state='PROCESSED', attempts=$4, last_error=null, processed_at=now() where org_id=$1 and source=$2 and event_id=$3 and state='FAILED' and attempts=$5", [orgId, source, e.eventId, attempts, prev.attempts])
        : await c.query("insert into inbound_events(org_id,source,event_id,event_type,state,attempts,payload,processed_at) values($1,$2,$3,$4,'PROCESSED',$5,$6,now()) on conflict (org_id,source,event_id) do nothing", [orgId, source, e.eventId, e.eventType, attempts, JSON.stringify(e.payload)]);
      if (!claimed.rowCount) return { status: "DUPLICATE" as const };
      const result = await handler(c); // a handler error rolls the claim back with it: no effect without its record, no record without its effect
      return { status: "APPLIED" as const, result };
    });
  }
  async resetDead(orgId: string, consumer: string, eventIds: string[]) {
    const source = consumer;
    return (await this.db.tenant(orgId, (c) => c.query("update inbound_events set state='FAILED', attempts=0, next_attempt_at=now(), last_error=null where org_id=$1 and source=$2 and event_id = any($3) and state='DEAD'", [orgId, source, eventIds]))).rowCount ?? 0;
  }
  isDuplicateError(err: unknown) { return (err as { code?: string })?.code === "23505"; }
}

export function inboxApi(d: Deps, opts: { random?: () => number; handlers?: Record<string, Handler> } = {}) {
  const { db } = d; const handlers = opts.handlers ?? HANDLERS; const store = new PgInboxStore(db); const clock = () => new Date(d.now());
  const runner = new inboxRunner.InboxRunner<Tx>(store, { retry: eventInbox.defaultRetry(opts.random ?? Math.random), now: clock });

  /** Runs one event through the shared runner. A PermanentError (a malformed event: retrying cannot help) goes straight to the dead letter instead of the retry schedule. */
  async function apply(orgId: string, source: string, e: Envelope): Promise<Outcome> {
    const handler = handlers[e.type]; if (!handler) return "IGNORED_NO_CONSUMER";
    const consumer = PgInboxStore.consumer(orgId, source); let permanent = false;
    const outcome = await runner.deliver({ orgId, consumer, eventId: e.eventId, eventType: e.type, payload: redact(e) }, async (tx) => {
      try { await handler(tx, orgId, source, e, d.now()); } catch (err) { if (err instanceof PermanentError) permanent = true; throw err; }
    });
    return permanent && outcome === "RETRY_SCHEDULED" ? kill(consumer, orgId, e.eventId) : outcome;
  }
  async function kill(consumer: string, orgId: string, eventId: string): Promise<Outcome> {
    const r = await store.find(orgId, consumer, eventId); if (r) await store.save({ ...r, state: "DEAD" });
    void orgId; return "DEAD_LETTERED";
  }

  /** Delivery from the Kiorex platform (service identity). */
  async function deliver(p: Principal, input: { source?: unknown; event?: unknown }): Promise<{ outcome: Outcome; eventId: string }> {
    if (p.role !== "SERVICE") throw new DomainError("FORBIDDEN", "inbound events come from the platform service identity");
    requirePermission(p, "radiology.inbox.deliver");
    const source = typeof input.source === "string" && /^[A-Za-z0-9_.:~-]{1,80}$/.test(input.source) ? input.source : (() => { throw new DomainError("INVALID_INPUT", "source must be 1 to 80 safe characters"); })();
    const e = parseEnvelope(input.event);
    if (!(await db.tenant(p.orgId, (c) => flagOn(c, p.orgId, FLAG_INBOX)))) throw new DomainError("FEATURE_DISABLED", `${FLAG_INBOX} is off for this organisation`);
    return { outcome: await apply(p.orgId, source, e), eventId: e.eventId };
  }

  async function listInbound(p: Principal, state?: string) {
    requirePermission(p, "radiology.inbox.replay");
    if (state && !["PROCESSED", "FAILED", "DEAD", "IGNORED"].includes(state)) throw new DomainError("INVALID_INPUT", "unknown state");
    return db.tenant(p.orgId, async (c) => (await c.query("select source, event_id, event_type, state, attempts, last_error, received_at, processed_at, next_attempt_at from inbound_events where ($1::text is null or state=$1) order by id desc limit 200", [state ?? null])).rows);
  }

  /** Controlled replay: an operator names the dead events and gives a reason; the shared runner resets them and each is reprocessed once, immediately; every one is audited. Processed events are never reprocessed. */
  async function replay(p: Principal, input: { eventIds?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.inbox.replay");
    const ids = Array.isArray(input.eventIds) ? input.eventIds.filter((x): x is string => typeof x === "string") : [];
    if (!ids.length || ids.length > 50) throw new DomainError("INVALID_INPUT", "name between 1 and 50 event ids");
    if (typeof input.reason !== "string" || input.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a replay needs a reason");
    const dead = (await db.tenant(p.orgId, (c) => c.query("select source, event_id, event_type, payload from inbound_events where org_id=$1 and event_id = any($2) and state='DEAD'", [p.orgId, ids]))).rows;
    const out: { eventId: string; outcome: Outcome | "SKIPPED" }[] = [];
    for (const id of ids) {
      const r = dead.find((x: Record<string, unknown>) => x.event_id === id); if (!r) { out.push({ eventId: id, outcome: "SKIPPED" }); continue; }
      const handler = handlers[r.event_type as string]; const consumer = PgInboxStore.consumer(p.orgId, r.source as string); let permanent = false;
      if (!handler) { out.push({ eventId: id, outcome: "IGNORED_NO_CONSUMER" }); continue; }
      runner.register(consumer, (org, payload) => db.tenant(org, async (c) => { try { await handler(c, org, r.source as string, payload as Envelope, d.now()); } catch (err) { if (err instanceof PermanentError) permanent = true; throw err; } }));
      const res = await runner.replayAndApply(p.orgId, consumer, [id]);
      let outcome: Outcome | "SKIPPED" = (res.results[0]?.outcome as Outcome | undefined) ?? "SKIPPED";
      if (permanent && outcome === "RETRY_SCHEDULED") outcome = await kill(consumer, p.orgId, id);
      await db.tenant(p.orgId, (c) => audit(c, p.orgId, p.userId, "INBOX_REPLAYED", "inbound_event", id, { reason: (input.reason as string).trim(), outcome }));
      out.push({ eventId: id, outcome });
    }
    return { results: out };
  }

  /** Background retry of FAILED events that are due. Wired in main.ts only when RM_INBOX_TICK is on. */
  async function inboxTick(): Promise<{ retried: number; applied: number; dead: number }> {
    const due = await db.system(async (c) => (await c.query("select org_id, source, payload from inbound_events where state='FAILED' and next_attempt_at <= $1 order by id limit 100", [d.now()])).rows);
    const out = { retried: 0, applied: 0, dead: 0 };
    for (const r of due) { const o = await apply(r.org_id as string, r.source as string, r.payload as Envelope); if (o === "NOT_DUE") continue; out.retried++; if (o === "APPLIED") out.applied++; if (o === "DEAD_LETTERED") out.dead++; }
    return out;
  }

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
