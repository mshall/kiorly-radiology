/**
 * E46 outbound for every vertical API in this repository (G-P1-04). The outbox state machine (claim lease, capped backoff, dead letter after maxAttempts,
 * org-scoped replay) is @kiorly/engines outboxRunner (0.10.0), injected as a port because this layer imports nothing outside itself. This file is only the SQL
 * store adapter for it plus the operator view. Table contract: outbox(id bigserial, org_id, idempotency_key, event jsonb, status PENDING|SENT|DEAD, attempts,
 * next_attempt_at, last_error); the engine's FAILED is stored as DEAD. Emission stays in each product's emit() (its local-only routing is product-specific).
 * A PermanentDeliveryError (contract mismatch, 4xx refusal) is dead at once: the sender wrapper marks the row and the adapter stores it as DEAD on that failure.
 */
import { DomainError } from "./errors.ts";
import { PermanentDeliveryError } from "./outbox-wire.ts";
import type { SqlClient, SqlDb } from "./inbox-store.ts";

export interface DispatchResult { sent: number; failed: number; dead: number }
interface DueRow { id: string; orgId: string; type: string; payload: unknown; attempts: number }
interface Policy { maxAttempts: number; leaseMs: number; backoffMs: (attempts: number) => number; claim: boolean }
/** The two @kiorly/engines outboxRunner functions this adapter drives (pass the `outboxRunner` namespace). Method syntax keeps the port structural. */
export interface OutboxRunnerPort {
  deliverDue(store: never, send: (row: DueRow) => Promise<void>, opts: { policy?: Partial<Policy>; now?: () => Date; limit?: number }): Promise<unknown>;
  replayFailed(store: never, orgId: string, ids: string[], now?: () => Date): Promise<{ reset: number; requested: number }>;
}
/** This repository's historical policy: 8 attempts, 2^n seconds capped at one hour, 60-second claim lease. */
export const OUTBOX_POLICY: Policy = { maxAttempts: 8, leaseMs: 60_000, backoffMs: (a) => Math.min(2 ** a * 1000, 3_600_000), claim: true };

/** engines outboxRunner.OutboxStore over the `outbox` table (structural). One instance per dispatch or replay: it counts outcomes for the caller. */
export class SqlOutboxStore<Tx extends SqlClient> {
  readonly permanent = new Map<string, string>(); readonly revived: string[] = []; sent = 0; failed = 0; dead = 0;
  private readonly db: SqlDb<Tx>;
  constructor(db: SqlDb<Tx>) { this.db = db; }
  async findByDedupe(): Promise<{ id: string } | null> { return null; }
  async insert(): Promise<void> { throw new Error("outbox rows are written by the product's emit() in its business transaction"); }
  async findDue(now: Date, limit: number): Promise<DueRow[]> {
    const rows = await this.db.system(async (c) => (await c.query("select id::text as id, org_id, event, attempts from outbox where status='PENDING' and next_attempt_at <= $1 order by id limit $2", [now, limit])).rows);
    return (rows as { id: string; org_id: string; event: { name?: string }; attempts: number }[]).map((r) => ({ id: r.id, orgId: r.org_id, type: String(r.event?.name ?? ""), payload: r.event, attempts: r.attempts }));
  }
  async claim(id: string, now: Date, leaseUntil: Date): Promise<boolean> {
    return ((await this.db.system((c) => c.query("update outbox set next_attempt_at=$3 where id=$1 and status='PENDING' and next_attempt_at <= $2", [id, now, leaseUntil]))).rowCount ?? 0) === 1;
  }
  async markSent(id: string, _at: Date, attempts: number): Promise<void> { await this.db.system((c) => c.query("update outbox set status='SENT', attempts=$2, last_error=null where id=$1", [id, attempts])); this.sent++; }
  async markFailed(id: string, attempts: number, nextAttemptAt: Date, error: string, dead: boolean): Promise<void> {
    const perm = this.permanent.get(id); const isDead = dead || perm !== undefined;
    await this.db.system((c) => c.query("update outbox set attempts=$2, status=$3, next_attempt_at=$4, last_error=$5 where id=$1", [id, attempts, isDead ? "DEAD" : "PENDING", nextAttemptAt, (perm ?? error).slice(0, 200)]));
    if (isDead) this.dead++; else this.failed++;
  }
  async resetFailed(orgId: string, ids: string[], now: Date): Promise<number> {
    const r = await this.db.system((c) => c.query("update outbox set status='PENDING', attempts=0, next_attempt_at=$3, last_error=null where org_id=$1 and id::text = any($2) and status='DEAD' returning id::text as id", [orgId, ids, now]));
    for (const row of r.rows as { id: string }[]) this.revived.push(row.id);
    return this.revived.length;
  }
}

/** One delivery pass through the engine: due rows are claimed (never sent twice), retried with backoff, dead after 8 attempts or at once when permanent. */
export async function dispatchSqlOutbox<Tx extends SqlClient>(db: SqlDb<Tx>, send: (ev: unknown) => Promise<void>, runner: OutboxRunnerPort, now = new Date()): Promise<DispatchResult> {
  const store = new SqlOutboxStore(db);
  await runner.deliverDue(store as never, async (row) => {
    try { await send(row.payload); } catch (e) { if (e instanceof PermanentDeliveryError) store.permanent.set(row.id, `${e.code}: ${e.message}`); throw e; }
  }, { policy: OUTBOX_POLICY, now: () => now, limit: 100 });
  return { sent: store.sent, failed: store.failed, dead: store.dead };
}

interface Who { orgId: string; userId: string }
/** Operator list and audited, permissioned replay of named DEAD rows (back to PENDING once, through the engine's replayFailed). `authorize` throws when the caller may not; `audit` writes the product's audit row. */
export function sqlOutboxOps<Tx extends SqlClient, P extends Who>(db: SqlDb<Tx>, now: () => string, runner: OutboxRunnerPort, authorize: (p: P) => void, audit: (c: Tx, p: P, outboxId: string, reason: string) => Promise<void>,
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
    const store = new SqlOutboxStore(db); await runner.replayFailed(store as never, p.orgId, ids, () => new Date(now())); const revived = store.revived; // engine: org-scoped reset of dead rows
    await db.tenant(p.orgId, async (c) => { for (const id of revived) await audit(c, p, id, (input.reason as string).trim()); });
    return { results: ids.map((id) => ({ id, outcome: revived.includes(id) ? "REQUEUED" : "SKIPPED" })) };
  }
  return { listOutbound, replayOutbound };
}
