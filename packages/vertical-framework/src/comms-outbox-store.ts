/**
 * ADR-101 (single communication layer), product side: one Postgres adapter for the `CommsOutboxStore` port of `@kiorex/engines` commsClient, shared by the
 * Radiology and Dental APIs. Structural types only (no dependency). Table: `comms_outbox` from the engines `COMMS_OUTBOX_DDL` (each product's migration),
 * plus the additive `final_status` / `final_at` columns that status callbacks fill. Times are epoch milliseconds on the port and timestamptz in the table.
 */
import type { SqlClient, SqlDb } from "./inbox-store.ts";

export interface CommsOutboxRowShape {
  id: string; orgId: string; idempotencyKey: string; purpose: string; request: Record<string, unknown> & { idempotencyKey: string };
  state: "PENDING" | "SENT" | "FAILED" | "EXPIRED"; attempts: number; nextAttemptAt: number; expiresAt: number; leaseUntil: number;
  communicationId?: string; acceptStatus?: string; lastError?: string; createdAt: number;
}
type Patch = Partial<Pick<CommsOutboxRowShape, "state" | "attempts" | "nextAttemptAt" | "leaseUntil" | "communicationId" | "acceptStatus" | "lastError">>;
const ms = (v: unknown) => (v instanceof Date ? v.getTime() : Date.parse(String(v)));

export class SqlCommsOutboxStore<Tx extends SqlClient> {
  private readonly db: SqlDb<Tx>;
  constructor(db: SqlDb<Tx>) { this.db = db; }
  private row = (r: Record<string, any>): CommsOutboxRowShape => ({ id: r.id, orgId: r.org_id, idempotencyKey: r.idempotency_key, purpose: r.purpose, request: r.request, state: r.state, attempts: Number(r.attempts),
    nextAttemptAt: ms(r.next_attempt_at), expiresAt: ms(r.expires_at), leaseUntil: ms(r.lease_until), createdAt: ms(r.created_at),
    ...(r.communication_id ? { communicationId: r.communication_id } : {}), ...(r.accept_status ? { acceptStatus: r.accept_status } : {}), ...(r.last_error ? { lastError: r.last_error } : {}) });
  /** Idempotent on (organisation, idempotencyKey). Pass a transaction client to enqueue in the same transaction as the domain change. */
  async enqueue(row: CommsOutboxRowShape, tx?: Tx): Promise<{ id: string; duplicate: boolean }> {
    const run = async (c: SqlClient) => {
      const ins = await c.query(`insert into comms_outbox(id,org_id,idempotency_key,purpose,request,state,attempts,next_attempt_at,expires_at) values($1,$2,$3,$4,$5,'PENDING',0,$6,$7)
        on conflict (org_id, idempotency_key) do nothing returning id`, [row.id, row.orgId, row.idempotencyKey, row.purpose, JSON.stringify(row.request), new Date(row.nextAttemptAt), new Date(row.expiresAt)]);
      if (ins.rowCount) return { id: row.id, duplicate: false };
      const cur = (await c.query("select id from comms_outbox where org_id=$1 and idempotency_key=$2", [row.orgId, row.idempotencyKey])).rows[0];
      return { id: String(cur?.id ?? row.id), duplicate: true };
    };
    return tx ? run(tx) : this.db.tenant(row.orgId, run);
  }
  /** Claims due rows across organisations with a lease (two dispatchers never send the same row at the same time). */
  async claimDue(now: number, limit: number, leaseMs: number): Promise<CommsOutboxRowShape[]> {
    return this.db.system(async (c) => (await c.query(`update comms_outbox set lease_until=$3, updated_at=now() where id in (
        select id from comms_outbox where state='PENDING' and next_attempt_at <= $1 and lease_until <= $1 order by next_attempt_at, created_at limit $2 for update skip locked) returning *`,
      [new Date(now), limit, new Date(now + leaseMs)])).rows.map(this.row));
  }
  async update(id: string, patch: Patch): Promise<void> {
    const map: Record<string, [string, (v: any) => unknown]> = { state: ["state", (v) => v], attempts: ["attempts", (v) => v], nextAttemptAt: ["next_attempt_at", (v) => new Date(v)], leaseUntil: ["lease_until", (v) => new Date(v)],
      communicationId: ["communication_id", (v) => v], acceptStatus: ["accept_status", (v) => v], lastError: ["last_error", (v) => (v == null ? null : String(v).slice(0, 200))] };
    const sets: string[] = []; const vals: unknown[] = [id];
    for (const [k, v] of Object.entries(patch)) { const m = map[k]; if (!m || v === undefined) continue; vals.push(m[1](v)); sets.push(`${m[0]}=$${vals.length}`); }
    if (!sets.length) return;
    await this.db.system((c) => c.query(`update comms_outbox set ${sets.join(", ")}, updated_at=now() where id=$1`, vals));
  }
}
