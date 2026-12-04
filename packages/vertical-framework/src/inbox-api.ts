/**
 * S24 merge (KVF 1.8): the inbound-event API that Radiology and Dental each wrote around the shared engine (@kiorex/engines inboxRunner over KVF SqlInboxStore).
 * Idempotent consumer: a delivery is recorded by (organisation, source, eventId) in the same transaction as the handler's effect; a failing handler is retried
 * with backoff and then dead-lettered; a malformed event (PermanentError) is dead at once; only an audited, permissioned replay of named dead events revives
 * them. The product supplies its handler table, who may deliver and replay, its flag, its audit line and (optionally) a redaction of what is stored.
 * KVF imports no engines code: the product passes the runner it built (`new inboxRunner.InboxRunner(store, { retry: eventInbox.defaultRetry(...), now })`).
 */
import { DomainError } from "./errors.ts";
import type { InboxRecordShape, SqlClient, SqlDb } from "./inbox-store.ts";

/** A malformed or impossible event: retrying cannot help, so it goes straight to the dead letter. */
export class PermanentError extends Error {}
export interface InboundEnvelope { eventId: string; type: string; aggregateType: string; aggregateId: string; occurredAt: string; data: Record<string, unknown> }
export type InboxHandler<Tx> = (c: Tx, orgId: string, source: string, e: InboundEnvelope, now: string) => Promise<void>;
export type InboundOutcome = "APPLIED" | "DUPLICATE" | "RETRY_SCHEDULED" | "DEAD_LETTERED" | "NOT_DUE" | "IGNORED_NO_CONSUMER";

/** The parts of the engines InboxRunner this module uses (structurally typed, so KVF needs no engines import). */
export interface InboxRunnerLike<Tx> {
  deliver(ev: { orgId: string; consumer: string; eventId: string; eventType: string; payload: unknown }, effect: (tx: Tx) => Promise<void>): Promise<string>;
  register(consumer: string, fn: (orgId: string, payload: unknown) => Promise<void>): void;
  replayAndApply(orgId: string, consumer: string, eventIds: string[]): Promise<{ results: { outcome?: string }[] }>;
}
export interface InboxStoreLike { find(orgId: string, consumer: string, eventId: string): Promise<InboxRecordShape | null | undefined>; save(r: InboxRecordShape): Promise<unknown> }

export interface InboxApiPorts<P, Tx extends SqlClient> {
  db: SqlDb<Tx>;
  now(): string;
  store: InboxStoreLike;
  runner: InboxRunnerLike<Tx>;
  handlers: Readonly<Record<string, InboxHandler<Tx>>>;
  /** Who is calling: organisation, user id and whether it is the platform service identity. */
  who(p: P): { orgId: string; userId: string; isService: boolean };
  /** Whether this caller may deliver (Radiology: radiology.inbox.deliver or radiology.partner.inbox; Dental: dental.inbox.deliver). */
  canDeliver(p: P): boolean;
  /** Whether this caller may list and replay (dead-letter operations). */
  canReplay(p: P): boolean;
  /** Whether inbound events are on for the organisation, and the flag key named in the refusal. */
  flagOn(c: Tx, orgId: string): Promise<boolean>;
  flagKey: string;
  /** The product's audit line (same shape as its other audit calls). */
  audit(c: Tx, orgId: string, actor: string, action: string, entity: string, entityId: string, detail: Record<string, unknown>): Promise<void>;
  /** What is stored for an event (e.g. Radiology hashes a consent token); default: the event as received. */
  redact?(e: InboundEnvelope): InboundEnvelope;
  /** The runner consumer for a source (default: the source itself). */
  consumer?(orgId: string, source: string): string;
}

const SOURCE = /^[A-Za-z0-9_.:~-]{1,80}$/;
const STATES = ["PROCESSED", "FAILED", "DEAD", "IGNORED"];

/** Shape check of an inbound envelope (ids, type and time as short text, data an object). Errors carry no payload content. */
export function parseInboundEnvelope(v: unknown): InboundEnvelope {
  if (!v || typeof v !== "object") throw new DomainError("INVALID_INPUT", "an event envelope is required");
  const e = v as Record<string, unknown>;
  for (const k of ["eventId", "type", "aggregateType", "aggregateId", "occurredAt"]) if (typeof e[k] !== "string" || !(e[k] as string).trim() || (e[k] as string).length > 200) throw new DomainError("INVALID_INPUT", `${k} is required`);
  if (!e.data || typeof e.data !== "object" || Array.isArray(e.data)) throw new DomainError("INVALID_INPUT", "data must be an object");
  return e as unknown as InboundEnvelope;
}

export function inboxApi<P, Tx extends SqlClient>(o: InboxApiPorts<P, Tx>) {
  const consumerOf = (orgId: string, source: string) => (o.consumer ? o.consumer(orgId, source) : source);
  const stored = (e: InboundEnvelope) => (o.redact ? o.redact(e) : e);

  async function kill(consumer: string, orgId: string, eventId: string): Promise<InboundOutcome> {
    const r = await o.store.find(orgId, consumer, eventId); if (r) await o.store.save({ ...r, state: "DEAD" }); return "DEAD_LETTERED";
  }
  /** One event through the runner; a PermanentError dead-letters at once instead of scheduling a retry. */
  async function apply(orgId: string, source: string, e: InboundEnvelope): Promise<InboundOutcome> {
    const handler = o.handlers[e.type]; if (!handler) return "IGNORED_NO_CONSUMER";
    const consumer = consumerOf(orgId, source); let permanent = false;
    const outcome = await o.runner.deliver({ orgId, consumer, eventId: e.eventId, eventType: e.type, payload: stored(e) }, async (tx) => {
      try { await handler(tx, orgId, source, e, o.now()); } catch (err) { if (err instanceof PermanentError) permanent = true; throw err; }
    }) as InboundOutcome;
    return permanent && outcome === "RETRY_SCHEDULED" ? kill(consumer, orgId, e.eventId) : outcome;
  }

  /** Delivery from the platform service identity: permission, source, envelope and the organisation's flag, then the runner. */
  async function deliverInbound(p: P, input: { source?: unknown; event?: unknown }): Promise<{ outcome: InboundOutcome; eventId: string }> {
    const w = o.who(p);
    if (!w.isService) throw new DomainError("FORBIDDEN", "inbound events come from the platform service identity");
    if (!o.canDeliver(p)) throw new DomainError("FORBIDDEN", "this identity may not deliver inbound events");
    const source = typeof input.source === "string" && SOURCE.test(input.source) ? input.source : null;
    if (!source) throw new DomainError("INVALID_INPUT", "source must be 1 to 80 safe characters");
    const e = parseInboundEnvelope(input.event);
    if (!(await o.db.tenant(w.orgId, (c) => o.flagOn(c, w.orgId)))) throw new DomainError("FEATURE_DISABLED", `${o.flagKey} is off for this organisation`, { key: o.flagKey, scope: "org" });
    return { outcome: await apply(w.orgId, source, e), eventId: e.eventId };
  }

  /** The organisation's inbound events (no payloads), newest first, optionally by state. */
  async function listInbound(p: P, state?: string) {
    if (!o.canReplay(p)) throw new DomainError("FORBIDDEN", "this identity may not read the inbound events");
    if (state && !STATES.includes(state)) throw new DomainError("INVALID_INPUT", "unknown state");
    const w = o.who(p);
    return o.db.tenant(w.orgId, async (c) => (await c.query("select source, event_id, event_type, state, attempts, last_error, received_at, processed_at, next_attempt_at from inbound_events where ($1::text is null or state=$1) order by id desc limit 200", [state ?? null])).rows);
  }

  /** Controlled replay: 1 to 50 named dead events and a reason; each is reprocessed once and audited. Processed events are never reprocessed. */
  async function replayInbound(p: P, input: { eventIds?: unknown; reason?: unknown }) {
    if (!o.canReplay(p)) throw new DomainError("FORBIDDEN", "this identity may not replay inbound events");
    const w = o.who(p);
    const ids = Array.isArray(input.eventIds) ? input.eventIds.filter((x): x is string => typeof x === "string") : [];
    if (!ids.length || ids.length > 50) throw new DomainError("INVALID_INPUT", "name between 1 and 50 event ids");
    if (typeof input.reason !== "string" || input.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a replay needs a reason");
    const reason = input.reason.trim().slice(0, 500);
    const dead = (await o.db.tenant(w.orgId, (c) => c.query("select source, event_id, event_type from inbound_events where org_id=$1 and event_id = any($2) and state='DEAD'", [w.orgId, ids]))).rows;
    const out: { eventId: string; outcome: InboundOutcome | "SKIPPED" }[] = [];
    for (const id of ids) {
      const r = dead.find((x) => x.event_id === id); if (!r) { out.push({ eventId: id, outcome: "SKIPPED" }); continue; }
      const source = String(r.source); const handler = o.handlers[String(r.event_type)]; if (!handler) { out.push({ eventId: id, outcome: "IGNORED_NO_CONSUMER" }); continue; }
      const consumer = consumerOf(w.orgId, source); let permanent = false;
      o.runner.register(consumer, (org, payload) => o.db.tenant(org, async (c) => { try { await handler(c, org, source, payload as InboundEnvelope, o.now()); } catch (err) { if (err instanceof PermanentError) permanent = true; throw err; } }));
      const res = await o.runner.replayAndApply(w.orgId, consumer, [id]);
      let outcome: InboundOutcome | "SKIPPED" = (res.results[0]?.outcome as InboundOutcome | undefined) ?? "SKIPPED";
      if (permanent && outcome === "RETRY_SCHEDULED") outcome = await kill(consumer, w.orgId, id);
      await o.db.tenant(w.orgId, (c) => o.audit(c, w.orgId, w.userId, "INBOX_REPLAYED", "inbound_event", id, { reason, outcome }));
      out.push({ eventId: id, outcome });
    }
    return { results: out };
  }

  /** Background retry of FAILED events that are due (all organisations). */
  async function inboxTick(): Promise<{ retried: number; applied: number; dead: number }> {
    const due = await o.db.system(async (c) => (await c.query("select org_id, source, payload from inbound_events where state='FAILED' and next_attempt_at <= $1 order by id limit 100", [o.now()])).rows);
    const out = { retried: 0, applied: 0, dead: 0 };
    for (const r of due) { const x = await apply(String(r.org_id), String(r.source), r.payload as InboundEnvelope); if (x === "NOT_DUE") continue; out.retried++; if (x === "APPLIED") out.applied++; if (x === "DEAD_LETTERED") out.dead++; }
    return out;
  }
  return { deliverInbound, listInbound, replayInbound, inboxTick };
}
