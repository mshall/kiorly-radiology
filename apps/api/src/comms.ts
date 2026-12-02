import { randomUUID } from "node:crypto";
import { commsClient } from "@kiorex/engines";
import { DomainError } from "@kiorly/radiology-domain";
import type { NotificationPort } from "@kiorly/radiology-domain";
import { SqlCommsOutboxStore } from "@kiorly/vertical-framework";
import type { CommsOutboxRowShape } from "@kiorly/vertical-framework";
import { audit } from "./db.ts";
import type { Db, Tx } from "./db.ts";
import { flagOn } from "./pacs-integration.ts";

/**
 * ADR-101 single communication layer, Radiology side (brief E.1). Every notification still goes through the one NotificationPort; this adapter decides per
 * organisation: flag `radiology.comms_via_hub` OFF = the legacy notifier exactly as before; ON with mode `shadow` (default) = legacy sends and the hub gets a
 * `dryRun` request in the durable `comms_outbox`; mode `primary` = the request is queued for the hub and the legacy notifier is skipped.
 * Safety: critical findings are written locally (finding row, worklist flag, escalation ladder) BEFORE anything is queued (clinical.ts), and a queued SAFETY_ALERT is
 * never reported as delivered, so the escalation and the phone fallback carry on exactly as without the hub. Nothing waits on the hub inside a request.
 * Contact data: Radiology stores no patient phone or e-mail; a patient is reachable only through their Kiorex link (`subjectRef`), staff through registered push devices.
 */
export const FLAG_COMMS = "radiology.comms_via_hub";
export type CommsMode = "off" | "shadow" | "primary";
const PURPOSE: Record<string, string> = {
  radiology_report_released: "RESULT_READY", radiology_report_ready: "RESULT_READY", radiology_appointment_reminder: "APPOINTMENT_REMINDER",
  radiology_critical_finding: "SAFETY_ALERT", radiology_critical_finding_escalation: "SAFETY_ALERT",
};
export const purposeFor = (template: string) => PURPOSE[template] ?? "STAFF_ALERT";
const safeKey = (k: string) => `rad:${k.replace(/[^A-Za-z0-9._:-]/g, "_")}`.slice(0, 128);
const HUB_CHANNEL: Record<string, commsClient.CommsChannel | undefined> = { PUSH: "PUSH", SMS: "SMS", EMAIL: "EMAIL" }; // PHONE_CALL has no hub channel: the phone fallback stays human

export async function commsModeOf(db: Db, orgId: string): Promise<CommsMode> {
  return db.tenant(orgId, async (c) => {
    if (!(await flagOn(c, orgId, FLAG_COMMS))) return "off";
    const v = (await c.query("select value from config_versions where org_id=$1 and key='comms_hub' order by version desc limit 1", [orgId])).rows[0]?.value as { mode?: string } | undefined;
    return v?.mode === "primary" ? "primary" : "shadow";
  });
}

type SendIn = Parameters<NotificationPort["send"]>[0] & { orgId?: string };

/** Builds the hub request, or null when nobody is reachable through the hub (no Kiorex link, no device). Variables are ids only: never names, findings or text. */
async function buildRequest(c: Tx, orgId: string, i: SendIn, dryRun: boolean): Promise<commsClient.CommsRequest | null> {
  const purpose = purposeFor(i.template);
  const patientKey = i.recipientUserId.startsWith("pt-") ? i.recipientUserId.slice(3) : null;
  let recipient: commsClient.CommsRequest["recipient"];
  if (patientKey) {
    const ref = (await c.query("select kiorex_passport_ref from patients where patient_key=$1", [patientKey])).rows[0]?.kiorex_passport_ref as string | undefined;
    if (!ref) return null;
    recipient = { ref: patientKey, kind: "PATIENT", subjectRef: ref };
  } else {
    const devices = (await c.query("select id, platform, token from push_devices where user_id=$1 and revoked_at is null", [i.recipientUserId])).rows as { id: string; platform: string; token: string }[];
    if (!devices.length) return null;
    recipient = { ref: i.recipientUserId, kind: "STAFF", push: devices.map((d) => ({ deviceRef: d.id, token: d.token, platform: d.platform, app: "kiorly" })) };
  }
  const ch = HUB_CHANNEL[i.channel];
  const req: commsClient.CommsRequest = {
    idempotencyKey: safeKey(dryRun ? `${i.idempotencyKey}:shadow` : i.idempotencyKey), orgId, purpose, templateKey: `radiology.${i.template.replace(/^radiology_/, "")}`,
    recipient, variables: Object.fromEntries(Object.entries(i.data).filter(([k]) => /(^|[a-z])(Id|id)$/.test(k) || k === "level").map(([k, v]) => [k, String(v)])),
    consent: { basis: purpose === "SAFETY_ALERT" ? "SAFETY" : "TRANSACTIONAL" }, ...(ch ? { channels: [ch] } : {}), ...(dryRun ? { dryRun: true } : {}),
  };
  return commsClient.localProblem(req) ? null : req;
}

export function commsApi(d: { db: Db; now: () => string; commsCallbackSecrets?: string[] }) {
  const { db } = d; const store = new SqlCommsOutboxStore<Tx>(db);
  const rowOf = (req: commsClient.CommsRequest): CommsOutboxRowShape => {
    const now = Date.parse(d.now()); const ttl = (commsClient.PURPOSE_RUNTIME[req.purpose]?.ttlSeconds ?? 86_400) * 1000;
    return { id: randomUUID(), orgId: req.orgId, idempotencyKey: req.idempotencyKey, purpose: req.purpose, request: req as never, state: "PENDING", attempts: 0, nextAttemptAt: now, expiresAt: now + ttl, leaseUntil: 0, createdAt: now };
  };
  /** Wraps the legacy notifier with the per-organisation hub routing. A queue failure never throws into the caller. */
  function hubRouted(legacy: NotificationPort): NotificationPort {
    return {
      async send(i: SendIn) {
        if (!i.orgId || i.channel === "PHONE_CALL") return legacy.send(i); // the phone call is a human path with no hub channel: never routed to the hub
        const mode = await commsModeOf(db, i.orgId);
        if (mode === "off") return legacy.send(i);
        const req = await db.tenant(i.orgId, (c) => buildRequest(c, i.orgId!, i, mode === "shadow")).catch(() => null);
        if (mode === "shadow") { const r = await legacy.send(i); if (req) await store.enqueue(rowOf(req)).catch(() => undefined); return r; }
        if (!req) return { delivered: false }; // unreachable through the hub: the caller's retry and dead letter (and, for safety, the phone fallback) apply
        try { await store.enqueue(rowOf(req)); } catch { return { delivered: false }; }
        return { delivered: req.purpose !== "SAFETY_ALERT", queued: true } as { delivered: boolean }; // queued is not delivered for a safety alert: escalation never treats it as reached
      },
    };
  }
  /**
   * Hub status callback (`POST /api/v1/webhooks/kiorex/communications`): signature over the raw body with the current or previous secret, de-duplicated on the event id,
   * final status recorded on the outbox row, dead push devices revoked, opt-outs audited (Radiology messages are transactional or safety; it keeps no marketing list).
   */
  async function receiveCommsStatus(rawBody: string, headers: Record<string, string | string[] | undefined>) {
    const secrets = (d.commsCallbackSecrets ?? []).filter((s) => s && s.length >= 16);
    if (!secrets.length) throw new DomainError("COMMS_NOT_CONFIGURED", "the hub callback secret is not configured");
    if (!commsClient.verifyCommsCallback({ secrets, rawBody, headers }).ok) throw new DomainError("INVALID_SIGNATURE", "callback signature rejected");
    const ev = commsClient.parseCommsStatusEvent(rawBody);
    const orgId = ev?.data.orgId;
    if (!ev || typeof orgId !== "string" || !orgId) throw new DomainError("INVALID_INPUT", "not a communication status event");
    return db.tenant(orgId, async (c) => {
      const fresh = await c.query("insert into inbound_events(org_id,source,event_id,event_type,state,attempts,payload,processed_at) values($1,'kiorex-comms',$2,$3,'PROCESSED',1,$4,now()) on conflict (org_id,source,event_id) do nothing",
        [orgId, ev.eventId, ev.type, JSON.stringify({ type: ev.type, communicationId: ev.data.communicationId ?? null, idempotencyKey: ev.data.idempotencyKey ?? null })]);
      if (!fresh.rowCount) return { status: "DUPLICATE" as const };
      if (ev.type !== "CommunicationOptOutRecorded" && typeof ev.data.idempotencyKey === "string")
        await c.query("update comms_outbox set final_status=$3, final_at=now(), communication_id=coalesce(communication_id,$4) where org_id=$1 and idempotency_key=$2", [orgId, ev.data.idempotencyKey, ev.type, ev.data.communicationId ?? null]);
      const dead = Array.isArray(ev.data.deadDeviceRefs) ? (ev.data.deadDeviceRefs as unknown[]).filter((x): x is string => typeof x === "string") : [];
      if (dead.length) await c.query("update push_devices set revoked_at=now() where org_id=$1 and id = any($2) and revoked_at is null", [orgId, dead]);
      await audit(c, orgId, "kiorex-comms", `COMMS_${ev.type.replace("Communication", "").toUpperCase()}`, "communication", String(ev.data.communicationId ?? ev.data.idempotencyKey ?? ev.eventId), { devicesRevoked: dead.length });
      return { status: "APPLIED" as const };
    });
  }
  return { hubRouted, receiveCommsStatus, commsStore: store, commsMode: (orgId: string) => commsModeOf(db, orgId) };
}
