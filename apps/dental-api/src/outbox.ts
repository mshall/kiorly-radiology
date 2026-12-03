import { outboxRunner } from "@kiorex/engines";
import { randomUUID } from "node:crypto";
import { DENTAL_EVENTS } from "@kiorly/dental-domain";
import type { DentalEventName } from "@kiorly/dental-domain";
import { DomainError, dispatchSqlOutbox, sqlOutboxOps, toWireEnvelope } from "@kiorly/vertical-framework";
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

export type { DispatchResult } from "@kiorly/vertical-framework";
/** Delivery through the shared outbox state machine (@kiorex/engines outboxRunner over the vertical-framework SQL store, G-P1-04). */
export const dispatchOutbox = (db: Db, send: (ev: unknown) => Promise<void>, now = new Date()) => dispatchSqlOutbox(db, send, outboxRunner, now);
/** Outbound dead letter: the shared list and audited, permissioned replay (engines replayFailed through vertical-framework sqlOutboxOps). */
export function outboxApi(d: { db: Db; now: () => string }) {
  return sqlOutboxOps<Tx, Principal>(d.db, d.now, outboxRunner, (p) => { if (!p.permissions.includes("dental.inbox.replay")) throw new DomainError("FORBIDDEN", "missing dental.inbox.replay"); }, (c, p, id, reason) => audit(c, p.orgId, p.userId, "OUTBOX_REPLAYED", "outbox_event", id, { reason }));
}
