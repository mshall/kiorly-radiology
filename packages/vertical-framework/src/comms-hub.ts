/**
 * S24 merge M3 (KVF 1.7): the product side of the MessagingHub (ADR-101) that Radiology and Dental each wrote: the durable outbox row for a hub request,
 * and the hub status callback (signature over the raw body with the current or previous secret, de-duplication on the event id in `inbound_events`,
 * the final status on the outbox row, an audit line). The engines `commsClient` verify and parse functions are passed in (KVF imports no engines code);
 * product-specific effects (revoking dead push devices, marking a reminder failed, an opt-out) run in `onEvent` inside the same transaction.
 */
import type { CommsOutboxRowShape } from "./comms-outbox-store.ts";
import type { SqlClient, SqlDb } from "./inbox-store.ts";
import { DomainError } from "./errors.ts";

/** The outbox row for one hub request: PENDING, due now, expiring after the purpose's time-to-live. */
export function commsOutboxRow(req: { orgId: string; idempotencyKey: string; purpose: string } & Record<string, unknown>, o: { id: string; nowMs: number; ttlSeconds?: number }): CommsOutboxRowShape {
  const ttl = (o.ttlSeconds ?? 86_400) * 1000;
  return { id: o.id, orgId: req.orgId, idempotencyKey: req.idempotencyKey, purpose: req.purpose, request: req as CommsOutboxRowShape["request"], state: "PENDING", attempts: 0, nextAttemptAt: o.nowMs, expiresAt: o.nowMs + ttl, leaseUntil: 0, createdAt: o.nowMs };
}

export interface HubStatusEvent { eventId: string; type: string; data: Record<string, unknown> & { orgId?: string; idempotencyKey?: string; communicationId?: string } }
export interface HubStatusPorts<Tx extends SqlClient> {
  /** Current and previous callback secrets (16+ characters each); empty = not configured. */
  secrets: readonly string[];
  /** engines commsClient.verifyCommsCallback (signature and timestamp window). */
  verify(i: { secrets: string[]; rawBody: string; headers: Record<string, string | string[] | undefined> }): boolean;
  /** engines commsClient.parseCommsStatusEvent. */
  parse(rawBody: string): HubStatusEvent | null;
  /** Product effects for a fresh event (same transaction). */
  onEvent?(c: Tx, orgId: string, ev: HubStatusEvent): Promise<void>;
  /** The product's audit line (same transaction). */
  audit(c: Tx, orgId: string, ev: HubStatusEvent): Promise<void>;
  fail?(code: string, message: string): Error;
}
/** Handles one hub status callback. APPLIED once per event id; a replay is DUPLICATE. */
export async function receiveHubStatus<Tx extends SqlClient>(db: SqlDb<Tx>, rawBody: string, headers: Record<string, string | string[] | undefined>, p: HubStatusPorts<Tx>): Promise<{ status: "APPLIED" | "DUPLICATE" }> {
  const fail = p.fail ?? ((code: string, message: string) => new DomainError(code, message));
  const secrets = p.secrets.filter((s) => typeof s === "string" && s.length >= 16);
  if (!secrets.length) throw fail("COMMS_NOT_CONFIGURED", "the hub callback secret is not configured");
  if (!p.verify({ secrets, rawBody, headers })) throw fail("INVALID_SIGNATURE", "callback signature rejected");
  const ev = p.parse(rawBody); const orgId = ev?.data.orgId;
  if (!ev || typeof orgId !== "string" || !orgId) throw fail("INVALID_INPUT", "not a communication status event");
  return db.tenant(orgId, async (c) => {
    const fresh = await c.query("insert into inbound_events(org_id,source,event_id,event_type,state,attempts,payload,processed_at) values($1,'kiorex-comms',$2,$3,'PROCESSED',1,$4,now()) on conflict (org_id,source,event_id) do nothing",
      [orgId, ev.eventId, ev.type, JSON.stringify({ type: ev.type, communicationId: ev.data.communicationId ?? null, idempotencyKey: ev.data.idempotencyKey ?? null })]);
    if (!fresh.rowCount) return { status: "DUPLICATE" as const };
    if (ev.type !== "CommunicationOptOutRecorded" && typeof ev.data.idempotencyKey === "string")
      await c.query("update comms_outbox set final_status=$3, final_at=now(), communication_id=coalesce(communication_id,$4) where org_id=$1 and idempotency_key=$2", [orgId, ev.data.idempotencyKey, ev.type, ev.data.communicationId ?? null]);
    await p.onEvent?.(c, orgId, ev);
    await p.audit(c, orgId, ev);
    return { status: "APPLIED" as const };
  });
}
