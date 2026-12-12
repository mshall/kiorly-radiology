/**
 * E46 inbound side, one Postgres storage adapter for the shared inbox runner (@kiorly/engines inboxRunner.InboxStore) used by every vertical API in this
 * repository. Structural types only (no dependency): any database wrapper with tenant(org, fn) and system(fn) over a client with query() fits.
 * Table contract (each product's migration): inbound_events(org_id, source, event_id, event_type, state PROCESSED|FAILED|DEAD|IGNORED, attempts,
 * next_attempt_at, last_error, payload jsonb, received_at, processed_at, unique(org_id, source, event_id)). The consumer is the source system.
 */
export interface SqlClient { query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, any>[]; rowCount: number | null }> }
export interface SqlDb<Tx extends SqlClient> { tenant<T>(orgId: string, fn: (c: Tx) => Promise<T>): Promise<T>; system<T>(fn: (c: Tx) => Promise<T>): Promise<T> }
export interface InboxRecordShape { orgId: string; consumer: string; eventId: string; eventType: string; state: "PROCESSED" | "FAILED" | "DEAD"; attempts: number; nextAttemptAt: Date; lastError: string | null; payload: unknown }
export interface InboxEventShape { orgId: string; consumer: string; eventId: string; eventType: string; payload: unknown }

export class SqlInboxStore<Tx extends SqlClient> {
  private readonly db: SqlDb<Tx>;
  constructor(db: SqlDb<Tx>) { this.db = db; }
  private rec = (r: Record<string, any>, consumer: string): InboxRecordShape => ({ orgId: r.org_id, consumer, eventId: r.event_id, eventType: r.event_type, state: r.state, attempts: Number(r.attempts), nextAttemptAt: new Date(r.next_attempt_at), lastError: r.last_error, payload: r.payload });
  async find(orgId: string, consumer: string, eventId: string): Promise<InboxRecordShape | null> {
    const r = (await this.db.tenant(orgId, (c) => c.query("select * from inbound_events where org_id=$1 and source=$2 and event_id=$3 and state in ('PROCESSED','FAILED','DEAD')", [orgId, consumer, eventId]))).rows[0];
    return r ? this.rec(r, consumer) : null;
  }
  async save(r: InboxRecordShape): Promise<void> {
    await this.db.tenant(r.orgId, (c) => c.query(`insert into inbound_events(org_id,source,event_id,event_type,state,attempts,next_attempt_at,last_error,payload) values($1,$2,$3,$4,$5,$6,$7,$8,$9)
      on conflict (org_id,source,event_id) do update set state=$5, attempts=$6, next_attempt_at=$7, last_error=$8`, [r.orgId, r.consumer, r.eventId, r.eventType, r.state, r.attempts, r.nextAttemptAt, r.lastError, JSON.stringify(r.payload)]));
  }
  /** Claim and effect in one transaction: a handler error rolls the claim back with it (no effect without its record, no record without its effect). */
  async applyOnce(e: InboxEventShape, prev: InboxRecordShape | null, attempts: number, handler: (tx: Tx) => Promise<unknown>): Promise<{ status: "DUPLICATE" } | { status: "APPLIED"; result: unknown }> {
    return this.db.tenant(e.orgId, async (c) => {
      const claimed = prev
        ? await c.query("update inbound_events set state='PROCESSED', attempts=$4, last_error=null, processed_at=now() where org_id=$1 and source=$2 and event_id=$3 and state='FAILED' and attempts=$5", [e.orgId, e.consumer, e.eventId, attempts, prev.attempts])
        : await c.query("insert into inbound_events(org_id,source,event_id,event_type,state,attempts,payload,processed_at) values($1,$2,$3,$4,'PROCESSED',$5,$6,now()) on conflict (org_id,source,event_id) do nothing", [e.orgId, e.consumer, e.eventId, e.eventType, attempts, JSON.stringify(e.payload)]);
      if (!claimed.rowCount) return { status: "DUPLICATE" as const };
      return { status: "APPLIED" as const, result: await handler(c) };
    });
  }
  async resetDead(orgId: string, consumer: string, eventIds: string[]): Promise<number> {
    return (await this.db.tenant(orgId, (c) => c.query("update inbound_events set state='FAILED', attempts=0, next_attempt_at=now(), last_error=null where org_id=$1 and source=$2 and event_id = any($3) and state='DEAD'", [orgId, consumer, eventIds]))).rowCount ?? 0;
  }
  isDuplicateError(err: unknown): boolean { return (err as { code?: string })?.code === "23505"; }
}
