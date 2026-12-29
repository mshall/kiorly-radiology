import { outboxRunner } from "@kiorly/engines";
import { buildEvent } from "@kiorly/radiology-domain";
import type { RadiologyEventName } from "@kiorly/radiology-domain";
import { randomUUID } from "node:crypto";
import { PermanentDeliveryError, VERTICAL_AGGREGATES, emitOutboxEvent, sqlOutboxOps } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Db, Tx } from "./db.ts";
import { MARKETPLACE_ROUTED, RADIOLOGY_AGGREGATES, contractPort } from "./wire.ts";
import { OutboxBreaker, outboxIsParked, outboxPastHorizon, outboxResilienceConfig, outboxRetryDelayMs } from "./outbox-resilience.ts";

/**
 * Transactional outbox: the event row commits with the business change. Queued for Kiorly (PENDING) only when the organisation is connected AND the Kiorly
 * receiver accepts the type (KIORLY_ROUTED); a release also needs the patient's Kiorly reference (`patientRef`), without which no Kiorly reader could match it.
 * Everything else is recorded as SENT/LOCAL_ONLY: the local audit trail of domain events.
 */
export async function emit(c: Tx, orgId: string, name: RadiologyEventName, payload: Record<string, string | number | boolean>, idempotencyKey: string, at: string): Promise<void> {
  const ev = buildEvent(name, { organizationId: orgId, ...payload }, { eventId: randomUUID(), occurredAt: at, tenantId: orgId, idempotencyKey });
  // shared KVF emit (S24 merge): strict contract check in test suites, PENDING only when connected and routed; a release for a patient with no Kiorly link stays local
  await emitOutboxEvent(c, ev as never, { aggregates: RADIOLOGY_AGGREGATES, contract: contractPort, routed: MARKETPLACE_ROUTED, strict: process.env.KX_CONTRACT_STRICT === "1", conflictTarget: "idempotency_key",
    keepLocal: (e) => e.name === "RadiologyReportReleased" && typeof payload.patientRef !== "string",
    strictFill: (e, data) => { if (e.name === "RadiologyReportReleased" && data.patientRef === undefined) data.patientRef = "LOCAL_ONLY_NO_KIORLY_LINK"; } });
}

/** Every aggregate-carrying event this API queues (own events, the cross-product vertical events, insurance claims): the ordering key is `<aggregateType>:<id>`. */
const RADIOLOGY_ORDERING_AGGREGATES: Record<string, readonly [string, string]> = { ...VERTICAL_AGGREGATES, ...RADIOLOGY_AGGREGATES, InsuranceClaimStateChanged: ["InsuranceClaim", "claimId"] };
/** Same shape as before (sent / failed = retryable failures kept pending / dead = rows now DEAD); `skippedByBreaker` appears only when the breaker held rows back. */
export type DispatchResult = { sent: number; failed: number; dead: number; skippedByBreaker?: number };
/** Claim lease of one delivery (as the shared policy had it): a crashed worker's row is offered again after it. */
const LEASE_MS = 60_000;
/** One Kiorly webhook per process, so one breaker. Process-local by design; the durable truth is the table (see outboxReport). */
export const outboxBreaker = new OutboxBreaker();
const BREAKER_KEY = "kiorly";
const MAX_ROUNDS = 20;

/**
 * SQL expression of a row's aggregate (`<aggregateType>:<id>`), from the contract aggregate maps; NULL for a type without one (no ordering for it). Built only from
 * constants of this repository and validated as identifiers, never from request data.
 */
function aggregateKeySql(a: string): string {
  const id = /^[A-Za-z0-9_]+$/;
  const arms = Object.entries(RADIOLOGY_ORDERING_AGGREGATES).filter(([n, [t, f]]) => id.test(n) && id.test(t) && id.test(f)).map(([n, [t, f]]) => `when '${n}' then '${t}:' || (${a}.event->'payload'->>'${f}')`);
  return arms.length ? `(case ${a}.event->>'name' ${arms.join(" ")} else null end)` : "null::text";
}

/**
 * Delivery of the outbound outbox. F-03 (V20.2 section 12), same behaviour as the Clinic outbox:
 * - a retryable failure keeps the row PENDING until it is older than the horizon (OUTBOX_DEAD_AFTER_MS, default 72 h); attempts only choose the cadence
 *   (fast 2^n seconds with jitter, then parked); a PermanentDeliveryError is DEAD at once;
 * - a row is attempted only while no earlier PENDING row of its aggregate exists (checked in the database, so it also holds across workers);
 * - a breaker stops the herd: after N consecutive failures the rest of the batch is left untouched (no attempt spent) and one probe goes through per cooldown.
 * It replaces the shared engine's attempt-count policy for this product (vertical-framework dispatchSqlOutbox, 8 attempts, about 4 minutes) without changing the table contract.
 */
export async function dispatchOutbox(db: Db, send: (ev: unknown) => Promise<void>, now = new Date(), o: { random?: () => number; limit?: number } = {}): Promise<DispatchResult> {
  const cfg = outboxResilienceConfig();
  const random = o.random ?? Math.random;
  const res = { sent: 0, failed: 0, dead: 0, skippedByBreaker: 0 };
  type Due = { id: string; org_id: string; event: { name?: string }; attempts: number; created_at: Date; horizon_started_at: Date | null };
  // A delivered or permanently refused row frees the next event of its aggregate, so the sweep selects again (bounded) instead of leaving it for the next interval.
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const progressBefore = res.sent + res.dead;
    const due = await db.system(async (c) => (await c.query(
      `select o.id::text as id, o.org_id, o.event, o.attempts, o.created_at, o.horizon_started_at from outbox o
       where o.status = 'PENDING' and o.next_attempt_at <= $1
         and not exists (select 1 from outbox p where p.org_id = o.org_id and p.id < o.id and p.status = 'PENDING' and ${aggregateKeySql("p")} = ${aggregateKeySql("o")})
       order by o.id limit $2`, [now, o.limit ?? 100])).rows as Due[]);
    for (const row of due) {
      if (!outboxBreaker.allow(BREAKER_KEY, now.getTime())) { res.skippedByBreaker++; continue; }
      const claimed = await db.system((c) => c.query("update outbox set next_attempt_at = $3 where id = $1::bigint and status = 'PENDING' and next_attempt_at <= $2", [row.id, now, new Date(now.getTime() + LEASE_MS)]));
      if (!claimed.rowCount) { outboxBreaker.release(BREAKER_KEY); continue; }
      const attempts = row.attempts + 1;
      try {
        await send(row.event);
        await db.system((c) => c.query("update outbox set status = 'SENT', attempts = $2, last_error = null where id = $1::bigint", [row.id, attempts]));
        outboxBreaker.success(BREAKER_KEY);
        res.sent++;
      } catch (e) {
        if (e instanceof PermanentDeliveryError) { // the receiver answered: it is up, the event is refused for good
          await db.system((c) => c.query("update outbox set status = 'DEAD', attempts = $2, last_error = $3 where id = $1::bigint", [row.id, attempts, `${e.code}: ${e.message}`.slice(0, 200)]));
          outboxBreaker.success(BREAKER_KEY);
          res.dead++;
          continue;
        }
        if (outboxBreaker.failure(BREAKER_KEY, now.getTime())) console.error("outbox breaker open: the Kiorly receiver keeps failing; rows are held, one probe per cooldown");
        const dead = outboxPastHorizon({ createdAt: row.created_at, horizonStartedAt: row.horizon_started_at }, now.getTime(), cfg);
        const text = (e instanceof Error ? e.message : String(e)).slice(0, 200);
        await db.system((c) => c.query("update outbox set attempts = $2, status = $3, next_attempt_at = $4, last_error = $5 where id = $1::bigint",
          [row.id, attempts, dead ? "DEAD" : "PENDING", new Date(now.getTime() + outboxRetryDelayMs(attempts, cfg, random)), dead ? `HORIZON: ${text}`.slice(0, 200) : text]));
        if (dead) res.dead++; else res.failed++;
      }
    }
    if (res.sent + res.dead === progressBefore || !due.length) break;
  }
  const { skippedByBreaker, ...counts } = res;
  return skippedByBreaker ? { ...counts, skippedByBreaker } : counts;
}

/** What the outbound outbox holds for one organisation (no payloads): waiting (never tried), retrying (fast cadence), parked (slow cadence), dead (waiting for an audited replay). */
export async function outboxReport(db: Db, orgId: string, now = new Date()) {
  const rows = await db.system(async (c) => (await c.query("select status, attempts, created_at from outbox where org_id = $1 and status in ('PENDING', 'DEAD') and coalesce(last_error, '') <> 'LOCAL_ONLY'", [orgId])).rows as { status: string; attempts: number; created_at: Date }[]);
  const out = { waiting: 0, retrying: 0, parked: 0, dead: 0, oldestPendingAgeMs: 0, breakerOpen: outboxBreaker.isOpen(BREAKER_KEY) };
  for (const r of rows) {
    if (r.status === "DEAD") { out.dead++; continue; }
    if (r.attempts === 0) out.waiting++; else if (outboxIsParked(r.attempts)) out.parked++; else out.retrying++;
    out.oldestPendingAgeMs = Math.max(out.oldestPendingAgeMs, now.getTime() - r.created_at.getTime());
  }
  return out;
}
/**
 * Outbound dead letter: the shared list and audited, permissioned replay (engines replayFailed through vertical-framework sqlOutboxOps). F-03: a replay also starts a
 * fresh horizon (`horizon_started_at`), so a replayed row is not dead again on its first failure just because it was created long ago.
 */
export function outboxApi(d: { db: Db; now: () => string }) {
  const authorize = (p: Principal) => { requirePermission(p, "radiology.inbox.replay"); };
  const runner = { ...outboxRunner, replayFailed: async (store: { revived?: string[] }, orgId: string, ids: string[], now: () => Date) => {
    const r = await outboxRunner.replayFailed(store as never, orgId, ids, now);
    const revived = store.revived ?? [];
    if (revived.length) await d.db.system((c) => c.query("update outbox set horizon_started_at = $3 where org_id = $1 and id::text = any($2) and status = 'PENDING'", [orgId, revived, now()]));
    return r;
  } } as unknown as typeof outboxRunner;
  return { ...sqlOutboxOps<Tx, Principal>(d.db, d.now, runner, authorize, (c, p, id, reason) => audit(c, p.orgId, p.userId, "OUTBOX_REPLAYED", "outbox_event", id, { reason }), (code, message) => new DomainError(code as never, message)),
    outboxReport: (p: Principal) => { authorize(p); return outboxReport(d.db, p.orgId, new Date(d.now())); } };
}
