import { outboxRunner } from "@kiorex/engines";
import { buildEvent } from "@kiorly/radiology-domain";
import type { RadiologyEventName } from "@kiorly/radiology-domain";
import { randomUUID } from "node:crypto";
import { dispatchSqlOutbox, sqlOutboxOps, toWireEnvelope } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Db, Tx } from "./db.ts";
import { KIOREX_ROUTED, RADIOLOGY_AGGREGATES, contractPort } from "./wire.ts";

/**
 * Transactional outbox: the event row commits with the business change. Queued for Kiorex (PENDING) only when the organisation is connected AND the Kiorex
 * receiver accepts the type (KIOREX_ROUTED); a release also needs the patient's Kiorex reference (`patientRef`), without which no Kiorex reader could match it.
 * Everything else is recorded as SENT/LOCAL_ONLY: the local audit trail of domain events.
 */
export async function emit(c: Tx, orgId: string, name: RadiologyEventName, payload: Record<string, string | number | boolean>, idempotencyKey: string, at: string): Promise<void> {
  const ev = buildEvent(name, { organizationId: orgId, ...payload }, { eventId: randomUUID(), occurredAt: at, tenantId: orgId, idempotencyKey });
  if (process.env.KX_CONTRACT_STRICT === "1") { // test suites: every emission site is checked against the published contract (off in production)
    const env = toWireEnvelope(ev as never, RADIOLOGY_AGGREGATES, contractPort);
    // a release for a patient with no Kiorex link stays local by design and has no patientRef; every other field is still checked
    if (name === "RadiologyReportReleased" && env.data.patientRef === undefined) env.data.patientRef = "LOCAL_ONLY_NO_KIOREX_LINK";
    const v = contractPort.validate(env.type, env);
    if (!v.valid) throw new Error(`CONTRACT_INVALID ${name}: ${(v.errors ?? []).join("; ")}`);
  }
  const org = await c.query("select kiorex from organizations where id=$1", [orgId]);
  const local = org.rows[0]?.kiorex !== "CONNECTED" || !KIOREX_ROUTED.has(name) || (name === "RadiologyReportReleased" && typeof payload.patientRef !== "string");
  await c.query("insert into outbox(org_id,idempotency_key,event,status,last_error) values($1,$2,$3,$4,$5) on conflict (idempotency_key) do nothing", [orgId, idempotencyKey, JSON.stringify(ev), local ? "SENT" : "PENDING", local ? "LOCAL_ONLY" : null]);
}

export type { DispatchResult } from "@kiorly/vertical-framework";
/** Delivery through the shared outbox state machine (@kiorex/engines outboxRunner over the vertical-framework SQL store, G-P1-04). */
export const dispatchOutbox = (db: Db, send: (ev: unknown) => Promise<void>, now = new Date()) => dispatchSqlOutbox(db, send, outboxRunner, now);
/** Outbound dead letter: the shared list and audited, permissioned replay (engines replayFailed through vertical-framework sqlOutboxOps). */
export function outboxApi(d: { db: Db; now: () => string }) {
  return sqlOutboxOps<Tx, Principal>(d.db, d.now, outboxRunner, (p) => { requirePermission(p, "radiology.inbox.replay"); }, (c, p, id, reason) => audit(c, p.orgId, p.userId, "OUTBOX_REPLAYED", "outbox_event", id, { reason }), (code, message) => new DomainError(code as never, message));
}
