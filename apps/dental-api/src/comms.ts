import { randomUUID } from "node:crypto";
import { commsClient } from "@kiorex/engines";
import { DomainError, SqlCommsOutboxStore } from "@kiorly/vertical-framework";
import type { CommsOutboxRowShape } from "@kiorly/vertical-framework";
import { audit } from "./db.ts";
import type { Db, Tx } from "./db.ts";
import { effectiveFlags, loadConfig } from "./core.ts";

/**
 * ADR-101 single communication layer, Dental side (brief E.2): appointment reminders and recalls through the Kiorex MessagingHub. `dental.comms_via_hub` (launch-locked,
 * depends on dental.enabled) selects the hub per organisation; the organisation's `comms_hub` mode is shadow (default: the existing notifier sends, the hub gets a
 * dryRun request) or primary (the request is queued in comms_outbox in the reminder's own transaction; the product never sends rendered text). `dental.messaging` keeps
 * meaning "messaging allowed at all": with it off nothing is queued for real sending. A patient is reachable only through their Kiorex link (patient_links).
 */
export const FLAG_COMMS = "dental.comms_via_hub";
export type CommsMode = "off" | "shadow" | "primary";
const PURPOSE: Record<string, { purpose: string; basis: "TRANSACTIONAL" | "OPTED_IN" }> = {
  APPOINTMENT_24H: { purpose: "APPOINTMENT_REMINDER", basis: "TRANSACTIONAL" }, APPOINTMENT_2H: { purpose: "APPOINTMENT_REMINDER", basis: "TRANSACTIONAL" },
  RECALL_DUE: { purpose: "RECALL_REMINDER", basis: "OPTED_IN" }, PLAN_FOLLOW_UP: { purpose: "APPOINTMENT_REMINDER", basis: "TRANSACTIONAL" }, POST_OP_CHECK: { purpose: "APPOINTMENT_REMINDER", basis: "TRANSACTIONAL" },
};
const HUB_CHANNEL: Record<string, commsClient.CommsChannel> = { SMS: "SMS", WHATSAPP: "WHATSAPP", EMAIL: "EMAIL", PUSH: "PUSH" };

export async function commsModeOf(c: Tx, orgId: string): Promise<CommsMode> {
  const flags = effectiveFlags((await c.query("select key, enabled from flag_state where org_id=$1", [orgId])).rows);
  if (!flags.has(FLAG_COMMS)) return "off";
  return (await loadConfig(c, orgId)).commsHubMode === "primary" ? "primary" : "shadow";
}

export function dentalComms(d: { db: Db; now: () => string; commsCallbackSecrets?: string[] }) {
  const store = new SqlCommsOutboxStore<Tx>(d.db);
  /** The hub request for one reminder row, or null when the patient has no Kiorex link (unreachable through the hub). Variables are ids and a time only. */
  async function reminderRequest(c: Tx, orgId: string, r: Record<string, any>, dryRun: boolean): Promise<commsClient.CommsRequest | null> {
    const p = PURPOSE[r.kind as string] ?? { purpose: "APPOINTMENT_REMINDER", basis: "TRANSACTIONAL" as const };
    const link = (await c.query("select kiorex_user_ref from patient_links where org_id=$1 and patient_ref=$2 and revoked_at is null order by linked_at desc limit 1", [orgId, r.patient_ref])).rows[0]?.kiorex_user_ref as string | undefined;
    if (!link) return null;
    const ch = HUB_CHANNEL[String(r.channel).toUpperCase()];
    const req: commsClient.CommsRequest = {
      idempotencyKey: `dental:${orgId}:${r.id}${dryRun ? ":shadow" : ""}`.replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 128), orgId, purpose: p.purpose,
      templateKey: `dental.${String(r.kind).toLowerCase()}`, locale: r.locale === "en" ? "en" : "ar", recipient: { ref: r.patient_ref, kind: "PATIENT", subjectRef: link },
      variables: { ...(r.appointment_id ? { appointmentId: String(r.appointment_id) } : {}), ...(r.recall_id ? { recallId: String(r.recall_id) } : {}) },
      consent: { basis: p.basis }, ...(ch ? { channels: [ch] } : {}), ...(dryRun ? { dryRun: true } : {}),
    };
    return commsClient.localProblem(req) ? null : req;
  }
  function rowOf(req: commsClient.CommsRequest): CommsOutboxRowShape {
    const now = Date.parse(d.now()); const ttl = (commsClient.PURPOSE_RUNTIME[req.purpose]?.ttlSeconds ?? 86_400) * 1000;
    return { id: randomUUID(), orgId: req.orgId, idempotencyKey: req.idempotencyKey, purpose: req.purpose, request: req as never, state: "PENDING", attempts: 0, nextAttemptAt: now, expiresAt: now + ttl, leaseUntil: 0, createdAt: now };
  }
  /** Queues inside the caller's transaction (the reminder row and its hub request commit together). */
  const enqueue = (c: Tx, req: commsClient.CommsRequest) => store.enqueue(rowOf(req), c);

  async function receiveCommsStatus(rawBody: string, headers: Record<string, string | string[] | undefined>) {
    const secrets = (d.commsCallbackSecrets ?? []).filter((s) => s && s.length >= 16);
    if (!secrets.length) throw new DomainError("COMMS_NOT_CONFIGURED", "the hub callback secret is not configured");
    if (!commsClient.verifyCommsCallback({ secrets, rawBody, headers }).ok) throw new DomainError("INVALID_SIGNATURE", "callback signature rejected");
    const ev = commsClient.parseCommsStatusEvent(rawBody); const orgId = ev?.data.orgId;
    if (!ev || typeof orgId !== "string" || !orgId) throw new DomainError("BAD_REQUEST", "not a communication status event");
    return d.db.tenant(orgId, async (c) => {
      const fresh = await c.query("insert into inbound_events(org_id,source,event_id,event_type,state,attempts,payload,processed_at) values($1,'kiorex-comms',$2,$3,'PROCESSED',1,$4,now()) on conflict (org_id,source,event_id) do nothing",
        [orgId, ev.eventId, ev.type, JSON.stringify({ type: ev.type, communicationId: ev.data.communicationId ?? null, idempotencyKey: ev.data.idempotencyKey ?? null })]);
      if (!fresh.rowCount) return { status: "DUPLICATE" as const };
      if (ev.type !== "CommunicationOptOutRecorded" && typeof ev.data.idempotencyKey === "string")
        await c.query("update comms_outbox set final_status=$3, final_at=now(), communication_id=coalesce(communication_id,$4) where org_id=$1 and idempotency_key=$2", [orgId, ev.data.idempotencyKey, ev.type, ev.data.communicationId ?? null]);
      if (ev.type === "CommunicationFailed" && typeof ev.data.idempotencyKey === "string") {
        const id = ev.data.idempotencyKey.split(":").slice(2).join(":"); // dental:<org>:<reminder id>
        await c.query("update reminders set state='FAILED', reason=$3 where org_id=$1 and id=$2 and state='SENT'", [orgId, id, `HUB_${String(ev.data.failureCode ?? "FAILED").slice(0, 40)}`]);
      }
      await audit(c, orgId, "kiorex-comms", `COMMS_${ev.type.replace("Communication", "").toUpperCase()}`, "communication", String(ev.data.communicationId ?? ev.data.idempotencyKey ?? ev.eventId), {});
      return { status: "APPLIED" as const };
    });
  }
  return { reminderRequest, enqueue, receiveCommsStatus, commsStore: store };
}
