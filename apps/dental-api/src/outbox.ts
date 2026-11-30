import { randomUUID } from "node:crypto";
import { DENTAL_EVENTS } from "@kiorly/dental-domain";
import type { DentalEventName } from "@kiorly/dental-domain";
import type { Db, Tx } from "./db.ts";

/**
 * Transactional outbox: the event row commits with the business change. Payloads are limited to the fields declared in DENTAL_EVENTS
 * (ids, versions, codes, hashes): anything else is dropped here, so a name, note or finding can never reach the outbox.
 * Disconnected organisations keep events local (never queued for Kiorex).
 */
export async function emit(c: Tx, orgId: string, name: DentalEventName, payload: Record<string, unknown>, idempotencyKey: string, at: string): Promise<void> {
  const def = DENTAL_EVENTS[name];
  const body: Record<string, unknown> = {};
  for (const f of def.fields) { if (payload[f] === undefined) throw new Error(`event ${name} is missing ${f}`); body[f] = payload[f]; }
  const ev = { eventId: randomUUID(), name, version: def.version, occurredAt: at, tenantId: orgId, idempotencyKey, payload: body };
  const org = await c.query("select kiorex from organizations where id=$1", [orgId]);
  const local = org.rows[0]?.kiorex !== "CONNECTED";
  await c.query("insert into outbox(org_id,idempotency_key,event,status,last_error) values($1,$2,$3,$4,$5) on conflict (org_id, idempotency_key) do nothing", [orgId, idempotencyKey, JSON.stringify(ev), local ? "SENT" : "PENDING", local ? "LOCAL_ONLY" : null]);
}

export interface DispatchResult { sent: number; failed: number; dead: number }
const MAX_ATTEMPTS = 8;
/** Retries with exponential backoff and a dead-letter state; safe to replay (consumers dedupe on idempotency_key). */
export async function dispatchOutbox(db: Db, send: (ev: unknown) => Promise<void>, now = new Date()): Promise<DispatchResult> {
  const res: DispatchResult = { sent: 0, failed: 0, dead: 0 };
  const rows = await db.system(async (c) => (await c.query("select id, event, attempts from outbox where status='PENDING' and next_attempt_at <= $1 order by id limit 100 for update skip locked", [now])).rows);
  for (const r of rows as { id: string; event: unknown; attempts: number }[]) {
    try { await send(r.event); await db.system((c) => c.query("update outbox set status='SENT', attempts=attempts+1, last_error=null where id=$1", [r.id])); res.sent++; }
    catch (e) {
      const attempts = r.attempts + 1; const dead = attempts >= MAX_ATTEMPTS;
      const next = new Date(now.getTime() + Math.min(2 ** attempts * 1000, 3_600_000));
      await db.system((c) => c.query("update outbox set attempts=$2, status=$3, next_attempt_at=$4, last_error=$5 where id=$1", [r.id, attempts, dead ? "DEAD" : "PENDING", next, String((e as Error).message).slice(0, 200)]));
      dead ? res.dead++ : res.failed++;
    }
  }
  return res;
}
