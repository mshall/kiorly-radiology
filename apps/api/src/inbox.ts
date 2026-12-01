import { createHash } from "node:crypto";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import { flagOn } from "./pacs-integration.ts";
import type { Deps } from "./deps.ts";

/**
 * E46 Event and Messaging, inbound side. Idempotent consumer: a delivery is recorded by (organisation, source, eventId) in the same transaction as the handler's effect,
 * so a redelivery never applies twice and a crash never leaves an effect without its record. A failing handler is retried with full-jitter backoff and then dead-lettered;
 * only an audited, permissioned replay revives a dead event. A malformed event is a permanent failure (dead at once: retrying cannot fix it).
 * Contract: platform/engines/event-inbox.ts (same states and semantics), implemented over Postgres.
 * Off until the organisation enables the launch-locked flag `radiology.inbound_inbox` with gate evidence.
 */
export const FLAG_INBOX = "radiology.inbound_inbox";
export const MAX_ATTEMPTS = 5;
export class PermanentError extends Error {}
export interface Envelope { eventId: string; type: string; aggregateType: string; aggregateId: string; occurredAt: string; data: Record<string, unknown> }
export type Outcome = "APPLIED" | "DUPLICATE_IGNORED" | "RETRY_SCHEDULED" | "DEAD_LETTERED" | "NOT_DUE" | "IGNORED_NO_CONSUMER";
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

/** E18: the consumer of the Clinic's RadiologyReferralIssued / Superseded / Cancelled (contract 1.19.0). Out-of-order and repeated deliveries converge: a cancellation is a tombstone that a late "issued" never revives, and an older version never overwrites a newer one. */
export const HANDLERS: Record<string, Handler> = {
  async RadiologyReferralIssued(c, orgId, source, e, now) {
    const d = e.data; const id = baseId(s(d.referralId, "referralId")); const version = n(d.version, "version");
    const cur = (await c.query("select version, status from referral_intake where org_id=$1 and source=$2 and referral_id=$3 for update", [orgId, source, id])).rows[0];
    if (cur && (cur.status === "CANCELLED" || Number(cur.version) >= version)) return; // cancelled stays cancelled; a stale or repeated version changes nothing
    const vals = [oneOf(d.modality, "modality", MODALITIES), oneOf(d.priority, "priority", PRIORITIES), when(d.validUntil, "validUntil"), s(d.digestSha256, "digestSha256", 128), oneOf(d.trustLevel, "trustLevel", ["PLATFORM_ATTESTED"]), consentHash(d), s(d.patientRef, "patientRef")];
    await c.query(`insert into referral_intake(org_id,source,referral_id,version,status,modality,priority,valid_until,digest_sha256,trust_level,consent_token_hash,patient_ref,updated_at) values($1,$2,$3,$4,'RECEIVED',$5,$6,$7,$8,$9,$10,$11,$12)
      on conflict (org_id,source,referral_id) do update set version=$4, status='RECEIVED', modality=$5, priority=$6, valid_until=$7, digest_sha256=$8, trust_level=$9, consent_token_hash=$10, patient_ref=$11, updated_at=$12`, [orgId, source, id, version, ...vals, now]);
  },
  async RadiologyReferralSuperseded(c, orgId, source, e, now) {
    const d = e.data; const id = baseId(s(d.referralId, "referralId")); const version = n(d.version, "version"); n(d.supersededByVersion, "supersededByVersion");
    const cur = (await c.query("select version, status from referral_intake where org_id=$1 and source=$2 and referral_id=$3 for update", [orgId, source, id])).rows[0];
    if (cur && (Number(cur.version) > version || cur.status === "CANCELLED")) return; // the newer version (or a cancellation) already arrived
    await c.query(`insert into referral_intake(org_id,source,referral_id,version,status,updated_at) values($1,$2,$3,$4,'SUPERSEDED',$5) on conflict (org_id,source,referral_id) do update set status='SUPERSEDED', version=$4, updated_at=$5`, [orgId, source, id, version, now]);
  },
  async RadiologyReferralCancelled(c, orgId, source, e, now) {
    const d = e.data; const id = baseId(s(d.referralId, "referralId")); const version = n(d.version, "version");
    const reason = d.reasonCode === undefined ? null : oneOf(d.reasonCode, "reasonCode", ["ISSUED_IN_ERROR", "CLINICAL_CHANGE", "PATIENT_REQUEST", "DUPLICATE", "OTHER"]); when(d.cancelledAt, "cancelledAt");
    await c.query(`insert into referral_intake(org_id,source,referral_id,version,status,cancel_reason,updated_at) values($1,$2,$3,$4,'CANCELLED',$5,$6)
      on conflict (org_id,source,referral_id) do update set status='CANCELLED', version=greatest(referral_intake.version,$4), cancel_reason=$5, updated_at=$6`, [orgId, source, id, version, reason, now]);
  },
};

const backoffMs = (attempt: number, random: () => number) => Math.floor(random() * Math.min(60_000, 1000 * 2 ** (attempt - 1)));
function parseEnvelope(v: unknown): Envelope {
  if (!v || typeof v !== "object") throw new DomainError("INVALID_INPUT", "an event envelope is required");
  const e = v as Record<string, unknown>;
  for (const k of ["eventId", "type", "aggregateType", "aggregateId", "occurredAt"]) if (typeof e[k] !== "string" || !(e[k] as string).trim() || (e[k] as string).length > 200) throw new DomainError("INVALID_INPUT", `${k} is required`);
  if (!e.data || typeof e.data !== "object" || Array.isArray(e.data)) throw new DomainError("INVALID_INPUT", "data must be an object");
  return e as unknown as Envelope;
}

export function inboxApi(d: Deps, opts: { random?: () => number; handlers?: Record<string, Handler> } = {}) {
  const { db } = d; const random = opts.random ?? Math.random; const handlers = opts.handlers ?? HANDLERS;

  /** Runs the handler inside a savepoint so its failure leaves the inbox row (and the rest of the transaction) intact. */
  async function process(c: Tx, orgId: string, row: { id: string; attempts: number }, source: string, e: Envelope): Promise<Outcome> {
    const handler = handlers[e.type]; const now = d.now();
    if (!handler) { await c.query("update inbound_events set state='IGNORED', last_error='no consumer for this event type', processed_at=null where id=$1", [row.id]); return "IGNORED_NO_CONSUMER"; }
    const attempts = row.attempts + 1;
    await c.query("savepoint h");
    try {
      await handler(c, orgId, source, e, now); await c.query("release savepoint h");
      await c.query("update inbound_events set state='PROCESSED', attempts=$2, last_error=null, processed_at=$3 where id=$1", [row.id, attempts, now]); return "APPLIED";
    } catch (err) {
      await c.query("rollback to savepoint h");
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 200);
      if (err instanceof PermanentError || attempts >= MAX_ATTEMPTS) { await c.query("update inbound_events set state='DEAD', attempts=$2, last_error=$3 where id=$1", [row.id, attempts, msg]); return "DEAD_LETTERED"; }
      await c.query("update inbound_events set state='FAILED', attempts=$2, last_error=$3, next_attempt_at=$4 where id=$1", [row.id, attempts, msg, new Date(Date.parse(now) + backoffMs(attempts, random))]);
      return "RETRY_SCHEDULED";
    }
  }

  /** Delivery from the Kiorex platform (service identity). */
  async function deliver(p: Principal, input: { source?: unknown; event?: unknown }): Promise<{ outcome: Outcome; eventId: string }> {
    if (p.role !== "SERVICE") throw new DomainError("FORBIDDEN", "inbound events come from the platform service identity");
    requirePermission(p, "radiology.inbox.deliver");
    const source = typeof input.source === "string" && /^[A-Za-z0-9_.:~-]{1,80}$/.test(input.source) ? input.source : (() => { throw new DomainError("INVALID_INPUT", "source must be 1 to 80 safe characters"); })();
    const e = parseEnvelope(input.event);
    return db.tenant(p.orgId, async (c) => {
      if (!(await flagOn(c, p.orgId, FLAG_INBOX))) throw new DomainError("FEATURE_DISABLED", `${FLAG_INBOX} is off for this organisation`);
      await c.query("select pg_advisory_xact_lock(hashtext($1))", [`inbox:${p.orgId}:${source}:${e.eventId}`]);
      const ins = await c.query("insert into inbound_events(org_id,source,event_id,event_type,state,payload) values($1,$2,$3,$4,'FAILED',$5) on conflict (org_id,source,event_id) do nothing returning id, attempts", [p.orgId, source, e.eventId, e.type, JSON.stringify(redact(e))]);
      let row = ins.rows[0] as { id: string; attempts: number } | undefined;
      if (!row) {
        const prev = (await c.query("select id, state, attempts, next_attempt_at from inbound_events where org_id=$1 and source=$2 and event_id=$3 for update", [p.orgId, source, e.eventId])).rows[0];
        if (prev.state === "PROCESSED") return { outcome: "DUPLICATE_IGNORED" as Outcome, eventId: e.eventId };
        if (prev.state === "DEAD") return { outcome: "DEAD_LETTERED" as Outcome, eventId: e.eventId }; // only a replay revives it
        if (prev.state === "FAILED" && new Date(prev.next_attempt_at).getTime() > Date.parse(d.now())) return { outcome: "NOT_DUE" as Outcome, eventId: e.eventId };
        row = { id: prev.id as string, attempts: Number(prev.attempts) };
      }
      return { outcome: await process(c, p.orgId, row, source, e), eventId: e.eventId };
    });
  }

  async function listInbound(p: Principal, state?: string) {
    requirePermission(p, "radiology.inbox.replay");
    if (state && !["PROCESSED", "FAILED", "DEAD", "IGNORED"].includes(state)) throw new DomainError("INVALID_INPUT", "unknown state");
    return db.tenant(p.orgId, async (c) => (await c.query("select source, event_id, event_type, state, attempts, last_error, received_at, processed_at, next_attempt_at from inbound_events where ($1::text is null or state=$1) order by id desc limit 200", [state ?? null])).rows);
  }

  /** Controlled replay: an operator names the dead events and gives a reason; each is reprocessed once, immediately, and audited. Processed events are never reprocessed. */
  async function replay(p: Principal, input: { eventIds?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.inbox.replay");
    const ids = Array.isArray(input.eventIds) ? input.eventIds.filter((x): x is string => typeof x === "string") : [];
    if (!ids.length || ids.length > 50) throw new DomainError("INVALID_INPUT", "name between 1 and 50 event ids");
    if (typeof input.reason !== "string" || input.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a replay needs a reason");
    return db.tenant(p.orgId, async (c) => {
      const out: { eventId: string; outcome: Outcome | "SKIPPED" }[] = [];
      for (const id of ids) {
        const r = (await c.query("select id, state, source, payload from inbound_events where org_id=$1 and event_id=$2 and state in ('DEAD','IGNORED') for update", [p.orgId, id])).rows[0];
        if (!r) { out.push({ eventId: id, outcome: "SKIPPED" }); continue; }
        const outcome = await process(c, p.orgId, { id: r.id, attempts: 0 }, r.source as string, r.payload as Envelope);
        await audit(c, p.orgId, p.userId, "INBOX_REPLAYED", "inbound_event", id, { reason: (input.reason as string).trim(), outcome });
        out.push({ eventId: id, outcome });
      }
      return { results: out };
    });
  }

  /** Background retry of FAILED events that are due. Wired in main.ts only when RM_INBOX_TICK is on. */
  async function inboxTick(): Promise<{ retried: number; applied: number; dead: number }> {
    const due = await db.system(async (c) => (await c.query("select org_id, source, event_id from inbound_events where state='FAILED' and next_attempt_at <= $1 order by id limit 100", [d.now()])).rows);
    const out = { retried: 0, applied: 0, dead: 0 };
    for (const r of due) await db.tenant(r.org_id as string, async (c) => {
      const row = (await c.query("select id, attempts, payload, state, next_attempt_at from inbound_events where org_id=$1 and source=$2 and event_id=$3 for update", [r.org_id, r.source, r.event_id])).rows[0];
      if (!row || row.state !== "FAILED" || new Date(row.next_attempt_at).getTime() > Date.parse(d.now())) return;
      const o = await process(c, r.org_id as string, { id: row.id, attempts: Number(row.attempts) }, r.source as string, row.payload as Envelope); out.retried++; if (o === "APPLIED") out.applied++; if (o === "DEAD_LETTERED") out.dead++;
    });
    return out;
  }

  async function listReferralIntake(p: Principal, status?: string) {
    requirePermission(p, "radiology.register");
    if (status && !["RECEIVED", "CANCELLED", "SUPERSEDED"].includes(status)) throw new DomainError("INVALID_INPUT", "unknown status");
    return db.tenant(p.orgId, async (c) => (await c.query("select source, referral_id, version, status, modality, priority, valid_until, trust_level, cancel_reason, first_seen_at, updated_at from referral_intake where ($1::text is null or status=$1) order by updated_at desc limit 200", [status ?? null])).rows);
  }
  return { deliverInbound: deliver, listInbound, replayInbound: replay, inboxTick, listReferralIntake };
}
