import { outboxRunner } from "@kiorly/engines";
import { buildEvent } from "@kiorly/radiology-domain";
import type { RadiologyEventName } from "@kiorly/radiology-domain";
import { randomUUID } from "node:crypto";
import { dispatchSqlOutbox, emitOutboxEvent, sqlOutboxOps } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Db, Tx } from "./db.ts";
import { MARKETPLACE_ROUTED, RADIOLOGY_AGGREGATES, contractPort } from "./wire.ts";

/**
 * Transactional outbox: the event row commits with the business change. Queued for Kiorly (PENDING) only when the organisation is connected AND the Kiorly
 * receiver accepts the type (KIOREX_ROUTED); a release also needs the patient's Kiorly reference (`patientRef`), without which no Kiorly reader could match it.
 * Everything else is recorded as SENT/LOCAL_ONLY: the local audit trail of domain events.
 */
export async function emit(c: Tx, orgId: string, name: RadiologyEventName, payload: Record<string, string | number | boolean>, idempotencyKey: string, at: string): Promise<void> {
  const ev = buildEvent(name, { organizationId: orgId, ...payload }, { eventId: randomUUID(), occurredAt: at, tenantId: orgId, idempotencyKey });
  // shared KVF emit (S24 merge): strict contract check in test suites, PENDING only when connected and routed; a release for a patient with no Kiorly link stays local
  await emitOutboxEvent(c, ev as never, { aggregates: RADIOLOGY_AGGREGATES, contract: contractPort, routed: MARKETPLACE_ROUTED, strict: process.env.KX_CONTRACT_STRICT === "1", conflictTarget: "idempotency_key",
    keepLocal: (e) => e.name === "RadiologyReportReleased" && typeof payload.patientRef !== "string",
    strictFill: (e, data) => { if (e.name === "RadiologyReportReleased" && data.patientRef === undefined) data.patientRef = "LOCAL_ONLY_NO_KIOREX_LINK"; } });
}

export type { DispatchResult } from "@kiorly/vertical-framework";
/** Delivery through the shared outbox state machine (@kiorly/engines outboxRunner over the vertical-framework SQL store, G-P1-04). */
export const dispatchOutbox = (db: Db, send: (ev: unknown) => Promise<void>, now = new Date()) => dispatchSqlOutbox(db, send, outboxRunner, now);
/** Outbound dead letter: the shared list and audited, permissioned replay (engines replayFailed through vertical-framework sqlOutboxOps). */
export function outboxApi(d: { db: Db; now: () => string }) {
  return sqlOutboxOps<Tx, Principal>(d.db, d.now, outboxRunner, (p) => { requirePermission(p, "radiology.inbox.replay"); }, (c, p, id, reason) => audit(c, p.orgId, p.userId, "OUTBOX_REPLAYED", "outbox_event", id, { reason }), (code, message) => new DomainError(code as never, message));
}
