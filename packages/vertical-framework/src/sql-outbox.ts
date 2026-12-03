/**
 * E46 outbound, one implementation for every vertical API in this repository (G-P1-04): the leased dispatcher of the transactional `outbox` table and the
 * operator view and audited replay of its dead letters. Structural types only (no dependency). Table contract: outbox(id bigserial, org_id, idempotency_key,
 * event jsonb, status PENDING|SENT|DEAD, attempts, next_attempt_at, last_error). Each product keeps only its event builder (what is emitted and whether it is local).
 */
import { DomainError } from "./errors.ts";
import { PermanentDeliveryError } from "./outbox-wire.ts";
import type { SqlClient, SqlDb } from "./inbox-store.ts";

export interface DispatchResult { sent: number; failed: number; dead: number }
const MAX_ATTEMPTS = 8, LEASE_MS = 60_000;

/** Retries with exponential backoff and a dead-letter state; rows are leased so two dispatchers never send the same row; contract and 4xx refusals are dead at once. */
export async function dispatchSqlOutbox<Tx extends SqlClient>(db: SqlDb<Tx>, send: (ev: unknown) => Promise<void>, now = new Date()): Promise<DispatchResult> {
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

interface Who { orgId: string; userId: string }
/** Operator list and audited, permissioned replay of named DEAD rows (back to PENDING once). `authorize` throws when the caller may not; `audit` writes the product's audit row. */
export function sqlOutboxOps<Tx extends SqlClient, P extends Who>(db: SqlDb<Tx>, now: () => string, authorize: (p: P) => void, audit: (c: Tx, p: P, outboxId: string, reason: string) => Promise<void>,
  /** The product's own error type, so its HTTP layer maps refusals to 4xx (default: the framework DomainError). */ fail: (code: string, message: string) => Error = (code, message) => new DomainError(code, message)) {
  async function listOutbound(p: P, status?: string) {
    authorize(p);
    if (status && !["PENDING", "SENT", "DEAD"].includes(status)) throw fail("INVALID_INPUT", "unknown status");
    return db.system(async (c) => (await c.query("select id::text as id, event->>'name' as type, event->>'eventId' as event_id, status, attempts, next_attempt_at, last_error from outbox where org_id=$1 and ($2::text is null or status=$2) and coalesce(last_error,'') <> 'LOCAL_ONLY' order by id desc limit 200", [p.orgId, status ?? null])).rows);
  }
  async function replayOutbound(p: P, input: { ids?: unknown; reason?: unknown }) {
    authorize(p);
    const ids = Array.isArray(input.ids) ? input.ids.filter((x): x is string => typeof x === "string" && /^\d{1,18}$/.test(x)) : [];
    if (!ids.length || ids.length > 50) throw fail("INVALID_INPUT", "name between 1 and 50 outbox ids");
    if (typeof input.reason !== "string" || input.reason.trim().length < 3) throw fail("REASON_REQUIRED", "a replay needs a reason");
    const revived = (await db.system((c) => c.query("update outbox set status='PENDING', attempts=0, next_attempt_at=$3, last_error=null where org_id=$1 and id::text = any($2) and status='DEAD' returning id::text as id", [p.orgId, ids, now()]))).rows.map((r) => r.id as string);
    await db.tenant(p.orgId, async (c) => { for (const id of revived) await audit(c, p, id, (input.reason as string).trim()); });
    return { results: ids.map((id) => ({ id, outcome: revived.includes(id) ? "REQUEUED" : "SKIPPED" })) };
  }
  return { listOutbound, replayOutbound };
}
