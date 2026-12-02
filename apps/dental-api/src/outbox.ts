import { randomUUID } from "node:crypto";
import { DENTAL_EVENTS } from "@kiorly/dental-domain";
import type { DentalEventName } from "@kiorly/dental-domain";
import { DomainError, PermanentDeliveryError, toWireEnvelope } from "@kiorly/vertical-framework";
import type { Db, Tx } from "./db.ts";
import { audit } from "./db.ts";
import type { Principal } from "./auth.ts";
import { KIOREX_ROUTED, DENTAL_AGGREGATES, contractPort } from "./wire.ts";

/**
 * Transactional outbox: the event row commits with the business change. Payloads are limited to the fields declared in DENTAL_EVENTS
 * (ids, versions, codes, hashes): anything else is dropped here, so a name, note or finding can never reach the outbox.
 * Queued for Kiorex (PENDING) only when the organisation is connected AND a Kiorex receiver accepts the type (KIOREX_ROUTED, empty today); everything else is the
 * local audit trail of domain events (SENT / LOCAL_ONLY).
 */
export async function emit(c: Tx, orgId: string, name: DentalEventName, payload: Record<string, unknown>, idempotencyKey: string, at: string): Promise<void> {
  const def = DENTAL_EVENTS[name];
  const body: Record<string, unknown> = {};
  for (const f of def.fields) { if (payload[f] === undefined) throw new Error(`event ${name} is missing ${f}`); body[f] = payload[f]; }
  const ev = { eventId: randomUUID(), name, version: def.version, occurredAt: at, tenantId: orgId, idempotencyKey, payload: body };
  if (process.env.KX_CONTRACT_STRICT === "1") { // test suites: every emission site is checked against the published contract (off in production)
    const env = toWireEnvelope(ev as never, DENTAL_AGGREGATES, contractPort); const v = contractPort.validate(env.type, env);
    if (!v.valid) throw new Error(`CONTRACT_INVALID ${name}: ${(v.errors ?? []).join("; ")}`);
  }
  const org = await c.query("select kiorex from organizations where id=$1", [orgId]);
  const local = org.rows[0]?.kiorex !== "CONNECTED" || !KIOREX_ROUTED.has(name);
  await c.query("insert into outbox(org_id,idempotency_key,event,status,last_error) values($1,$2,$3,$4,$5) on conflict (org_id, idempotency_key) do nothing", [orgId, idempotencyKey, JSON.stringify(ev), local ? "SENT" : "PENDING", local ? "LOCAL_ONLY" : null]);
}

export interface DispatchResult { sent: number; failed: number; dead: number }
const MAX_ATTEMPTS = 8;
const LEASE_MS = 60_000;
/** Retries with exponential backoff and a dead-letter state; rows are leased so two dispatchers never send the same row; contract or 4xx refusals are dead at once. */
export async function dispatchOutbox(db: Db, send: (ev: unknown) => Promise<void>, now = new Date()): Promise<DispatchResult> {
  const res: DispatchResult = { sent: 0, failed: 0, dead: 0 };
  const rows = await db.system(async (c) => (await c.query("update outbox set next_attempt_at=$2 where id in (select id from outbox where status='PENDING' and next_attempt_at <= $1 order by id limit 100 for update skip locked) returning id, event, attempts", [now, new Date(now.getTime() + LEASE_MS)])).rows);
  for (const r of rows as { id: string; event: unknown; attempts: number }[]) {
    try { await send(r.event); await db.system((c) => c.query("update outbox set status='SENT', attempts=attempts+1, last_error=null where id=$1", [r.id])); res.sent++; }
    catch (e) {
      const attempts = r.attempts + 1; const dead = attempts >= MAX_ATTEMPTS || e instanceof PermanentDeliveryError;
      const next = new Date(now.getTime() + Math.min(2 ** attempts * 1000, 3_600_000));
      await db.system((c) => c.query("update outbox set attempts=$2, status=$3, next_attempt_at=$4, last_error=$5 where id=$1", [r.id, attempts, dead ? "DEAD" : "PENDING", next, String(e instanceof PermanentDeliveryError ? `${e.code}: ${e.message}` : (e as Error).message).slice(0, 200)]));
      dead ? res.dead++ : res.failed++;
    }
  }
  return res;
}

const need = (p: Principal, perm: string) => { if (!p.permissions.includes(perm)) throw new DomainError("FORBIDDEN", `missing ${perm}`); };
/** Outbound dead letter: list and an audited, permissioned replay of named DEAD rows (back to PENDING once). */
export function outboxApi(d: { db: Db; now: () => string }) {
  const { db } = d;
  async function listOutbound(p: Principal, status?: string) {
    need(p, "dental.inbox.replay");
    if (status && !["PENDING", "SENT", "DEAD"].includes(status)) throw new DomainError("INVALID_INPUT", "unknown status");
    return db.system(async (c) => (await c.query("select id::text as id, event->>'name' as type, event->>'eventId' as event_id, status, attempts, next_attempt_at, last_error from outbox where org_id=$1 and ($2::text is null or status=$2) and coalesce(last_error,'') <> 'LOCAL_ONLY' order by id desc limit 200", [p.orgId, status ?? null])).rows);
  }
  async function replayOutbound(p: Principal, input: { ids?: unknown; reason?: unknown }) {
    need(p, "dental.inbox.replay");
    const ids = Array.isArray(input.ids) ? input.ids.filter((x): x is string => typeof x === "string" && /^\d{1,18}$/.test(x)) : [];
    if (!ids.length || ids.length > 50) throw new DomainError("INVALID_INPUT", "name between 1 and 50 outbox ids");
    if (typeof input.reason !== "string" || input.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a replay needs a reason");
    const revived = (await db.system((c) => c.query("update outbox set status='PENDING', attempts=0, next_attempt_at=$3, last_error=null where org_id=$1 and id::text = any($2) and status='DEAD' returning id::text as id", [p.orgId, ids, d.now()]))).rows.map((r) => r.id as string);
    await db.tenant(p.orgId, async (c) => { for (const id of revived) await audit(c, p.orgId, p.userId, "OUTBOX_REPLAYED", "outbox_event", id, { reason: (input.reason as string).trim() }); });
    return { results: ids.map((id) => ({ id, outcome: revived.includes(id) ? "REQUEUED" : "SKIPPED" })) };
  }
  return { listOutbound, replayOutbound };
}
