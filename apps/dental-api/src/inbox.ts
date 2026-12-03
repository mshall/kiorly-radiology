import { createHash } from "node:crypto";
import { eventInbox, inboxRunner } from "@kiorex/engines";
import { DomainError, SqlInboxStore } from "@kiorly/vertical-framework";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Db, Tx } from "./db.ts";
import { effectiveFlags } from "./core.ts";

/**
 * E46 inbound side for Kiorly Dental, on the same shared engine as Radiology (@kiorex/engines inboxRunner over vertical-framework SqlInboxStore): dedupe by
 * (organisation, source, eventId) in the same transaction as the effect, full-jitter retry, dead letter, and an audited, permissioned replay.
 * Gate: the platform service identity with dental.inbox.deliver, and the organisation's launch-locked dental.marketplace flag (inbound events only come from Kiorex).
 */
export const INBOX_FLAG = "dental.marketplace";
export class PermanentError extends Error {}
export interface Envelope { eventId: string; type: string; aggregateType: string; aggregateId: string; occurredAt: string; data: Record<string, unknown> }
export type Outcome = inboxRunner.InboxOutcome | "IGNORED_NO_CONSUMER";
type Handler = (c: Tx, orgId: string, source: string, e: Envelope, now: string) => Promise<void>;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const s = (v: unknown, name: string, max = 200): string => { if (typeof v === "string" && v.trim() && v.length <= max) return v; throw new PermanentError(`${name} is missing or not text up to ${max} characters`); };
/** Revocations of these purposes do not touch clinical sharing; every other purpose (including an unknown one) does: fail closed. */
export const NON_CLINICAL_PURPOSES = ["MARKETING", "ANALYTICS", "NEWSLETTER", "PROMOTIONS"];

export const HANDLERS: Record<string, Handler> = {
  /**
   * contracts 1.21.0 PatientConsentRevoked: `patientId` is the Kiorex reference the patient linked with (patient_links.kiorex_user_ref). The link that lets the
   * Kiorex patient app read this practice's records is revoked; the practice's own records are untouched (they are the practice's legal record).
   */
  async PatientConsentRevoked(c, orgId, source, e, now) {
    const d = e.data; const patientId = s(d.patientId, "patientId", 128); const purpose = s(d.purposeCode, "purposeCode", 64); s(d.consentId, "consentId", 128);
    if (NON_CLINICAL_PURPOSES.includes(purpose.toUpperCase())) return;
    const r = await c.query("update patient_links set revoked_at=$3 where org_id=$1 and kiorex_user_ref=$2 and revoked_at is null", [orgId, patientId, now]);
    await audit(c, orgId, `inbox:${source}`, "CONSENT_REVOKED_APPLIED", "patient_consent", sha(patientId).slice(0, 16), { purposeCode: purpose, linksRevoked: r.rowCount ?? 0 });
  },
};

function parseEnvelope(v: unknown): Envelope {
  if (!v || typeof v !== "object") throw new DomainError("INVALID_INPUT", "an event envelope is required");
  const e = v as Record<string, unknown>;
  for (const k of ["eventId", "type", "aggregateType", "aggregateId", "occurredAt"]) if (typeof e[k] !== "string" || !(e[k] as string).trim() || (e[k] as string).length > 200) throw new DomainError("INVALID_INPUT", `${k} is required`);
  if (!e.data || typeof e.data !== "object" || Array.isArray(e.data)) throw new DomainError("INVALID_INPUT", "data must be an object");
  return e as unknown as Envelope;
}
const need = (p: Principal, perm: string) => { if (!p.permissions.includes(perm)) throw new DomainError("FORBIDDEN", `missing ${perm}`); };

export function inboxApi(d: { db: Db; now: () => string }, opts: { random?: () => number; handlers?: Record<string, Handler> } = {}) {
  const { db } = d; const handlers = opts.handlers ?? HANDLERS; const store = new SqlInboxStore<Tx>(db); const clock = () => new Date(d.now());
  const runner = new inboxRunner.InboxRunner<Tx>(store as unknown as inboxRunner.InboxStore<Tx>, { retry: eventInbox.defaultRetry(opts.random ?? Math.random), now: clock });

  async function kill(source: string, orgId: string, eventId: string): Promise<Outcome> { const r = await store.find(orgId, source, eventId); if (r) await store.save({ ...r, state: "DEAD" }); return "DEAD_LETTERED"; }
  async function apply(orgId: string, source: string, e: Envelope): Promise<Outcome> {
    const handler = handlers[e.type]; if (!handler) return "IGNORED_NO_CONSUMER";
    let permanent = false;
    const outcome = await runner.deliver({ orgId, consumer: source, eventId: e.eventId, eventType: e.type, payload: e }, async (tx) => {
      try { await handler(tx, orgId, source, e, d.now()); } catch (err) { if (err instanceof PermanentError) permanent = true; throw err; }
    });
    return permanent && outcome === "RETRY_SCHEDULED" ? kill(source, orgId, e.eventId) : outcome;
  }

  async function deliverInbound(p: Principal, input: { source?: unknown; event?: unknown }): Promise<{ outcome: Outcome; eventId: string }> {
    if (p.role !== "SERVICE") throw new DomainError("FORBIDDEN", "inbound events come from the platform service identity");
    need(p, "dental.inbox.deliver");
    const source = typeof input.source === "string" && /^[A-Za-z0-9_.:~-]{1,80}$/.test(input.source) ? input.source : (() => { throw new DomainError("INVALID_INPUT", "source must be 1 to 80 safe characters"); })();
    const e = parseEnvelope(input.event);
    const on = await db.tenant(p.orgId, async (c) => effectiveFlags((await c.query("select key, enabled, gate_evidence from flag_state where org_id=$1", [p.orgId])).rows).has(INBOX_FLAG));
    if (!on) throw new DomainError("FEATURE_DISABLED", `${INBOX_FLAG} is off for this organisation`);
    return { outcome: await apply(p.orgId, source, e), eventId: e.eventId };
  }
  async function listInbound(p: Principal, state?: string) {
    need(p, "dental.inbox.replay");
    if (state && !["PROCESSED", "FAILED", "DEAD", "IGNORED"].includes(state)) throw new DomainError("INVALID_INPUT", "unknown state");
    return db.tenant(p.orgId, async (c) => (await c.query("select source, event_id, event_type, state, attempts, last_error, received_at, processed_at, next_attempt_at from inbound_events where ($1::text is null or state=$1) order by id desc limit 200", [state ?? null])).rows);
  }
  /** Controlled replay: named dead events only, with a reason; each is reprocessed once and audited. Processed events are never reprocessed. */
  async function replayInbound(p: Principal, input: { eventIds?: unknown; reason?: unknown }) {
    need(p, "dental.inbox.replay");
    const ids = Array.isArray(input.eventIds) ? input.eventIds.filter((x): x is string => typeof x === "string") : [];
    if (!ids.length || ids.length > 50) throw new DomainError("INVALID_INPUT", "name between 1 and 50 event ids");
    if (typeof input.reason !== "string" || input.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a replay needs a reason");
    const dead = (await db.tenant(p.orgId, (c) => c.query("select source, event_id, event_type, payload from inbound_events where org_id=$1 and event_id = any($2) and state='DEAD'", [p.orgId, ids]))).rows;
    const out: { eventId: string; outcome: Outcome | "SKIPPED" }[] = [];
    for (const id of ids) {
      const r = dead.find((x) => x.event_id === id); if (!r) { out.push({ eventId: id, outcome: "SKIPPED" }); continue; }
      const handler = handlers[r.event_type as string]; if (!handler) { out.push({ eventId: id, outcome: "IGNORED_NO_CONSUMER" }); continue; }
      let permanent = false;
      runner.register(r.source as string, (org, payload) => db.tenant(org, async (c) => { try { await handler(c, org, r.source as string, payload as Envelope, d.now()); } catch (err) { if (err instanceof PermanentError) permanent = true; throw err; } }));
      const res = await runner.replayAndApply(p.orgId, r.source as string, [id]);
      let outcome: Outcome | "SKIPPED" = (res.results[0]?.outcome as Outcome | undefined) ?? "SKIPPED";
      if (permanent && outcome === "RETRY_SCHEDULED") outcome = await kill(r.source as string, p.orgId, id);
      await db.tenant(p.orgId, (c) => audit(c, p.orgId, p.userId, "INBOX_REPLAYED", "inbound_event", id, { reason: (input.reason as string).trim(), outcome }));
      out.push({ eventId: id, outcome });
    }
    return { results: out };
  }
  async function inboxTick(): Promise<{ retried: number; applied: number; dead: number }> {
    const due = await db.system(async (c) => (await c.query("select org_id, source, payload from inbound_events where state='FAILED' and next_attempt_at <= $1 order by id limit 100", [d.now()])).rows);
    const out = { retried: 0, applied: 0, dead: 0 };
    for (const r of due) { const o = await apply(r.org_id as string, r.source as string, r.payload as Envelope); if (o === "NOT_DUE") continue; out.retried++; if (o === "APPLIED") out.applied++; if (o === "DEAD_LETTERED") out.dead++; }
    return out;
  }
  return { deliverInbound, listInbound, replayInbound, inboxTick };
}
