import { randomUUID } from "node:crypto";
import { commsClient } from "@kiorex/engines";
import { checkTemplateVariables, templateKeyFor } from "@kiorex/contracts";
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
  radiology_report_released: "RESULT_READY", radiology_report_ready: "RESULT_READY", radiology_appointment_reminder: "APPOINTMENT_REMINDER", radiology_prep_instructions: "APPOINTMENT_REMINDER",
  radiology_waitlist_offer: "WAITLIST_OFFER", radiology_recall_reminder: "RECALL_REMINDER", radiology_review_invitation: "REVIEW_INVITATION",
  radiology_critical_finding: "SAFETY_ALERT", radiology_critical_finding_escalation: "SAFETY_ALERT",
};
const CONSENTED = new Set(["WAITLIST_OFFER", "RECALL_REMINDER", "REVIEW_INVITATION"]);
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

const DEEP_LINK: Record<string, { kind: string; refKey: string }> = {
  RESULT_READY: { kind: "REPORT", refKey: "reportId" }, SAFETY_ALERT: { kind: "ALERT", refKey: "findingId" }, APPOINTMENT_REMINDER: { kind: "APPOINTMENT", refKey: "bookingId" },
  WAITLIST_OFFER: { kind: "OFFER", refKey: "offerId" }, RECALL_REMINDER: { kind: "FOLLOW_UP", refKey: "followupId" }, REVIEW_INVITATION: { kind: "APPOINTMENT", refKey: "bookingId" }, /* never SURVEY with a booking id: the hub copies a SURVEY ref into a link URL (contracts 1.61.0 expects a signed token there) */ STAFF_ALERT: { kind: "ALERT", refKey: "findingId" },
};
/** Language-neutral display values (the hub picks the language from the recipient's Passport preference or the market default, so the product never fixes one). */
const fmt = (iso: string, tz: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === "24" ? "00" : p.hour}:${p.minute}` };
};

/**
 * Builds the hub request from the contracts 1.33.0 template catalogue: one template per purpose (`templateKeyFor("kiorly-radiology", purpose)`), catalogue variables only
 * (org, date, time, count), ids only in `deepLink.ref`. Checked with `checkTemplateVariables` before anything is queued. Returns null with a reason when the hub cannot take it.
 */
export async function buildRequest(c: Tx, orgId: string, i: SendIn, dryRun: boolean): Promise<{ req: commsClient.CommsRequest | null; reason?: string }> {
  const purpose = purposeFor(i.template);
  const templateKey = templateKeyFor("kiorly-radiology", purpose); if (!templateKey) return { req: null, reason: "TEMPLATE_UNKNOWN" };
  const patientKey = i.recipientUserId.startsWith("pt-") ? i.recipientUserId.slice(3) : null;
  let recipient: commsClient.CommsRequest["recipient"];
  if (patientKey) {
    const ref = (await c.query("select kiorex_passport_ref from patients where patient_key=$1", [patientKey])).rows[0]?.kiorex_passport_ref as string | undefined;
    if (!ref) return { req: null, reason: "RECIPIENT_UNREACHABLE" };
    recipient = { ref: patientKey, kind: "PATIENT", subjectRef: ref };
  } else {
    const devices = (await c.query("select id, platform, token from push_devices where user_id=$1 and revoked_at is null", [i.recipientUserId])).rows as { id: string; platform: string; token: string }[];
    if (!devices.length) return { req: null, reason: "RECIPIENT_UNREACHABLE" };
    recipient = { ref: i.recipientUserId, kind: "STAFF", push: devices.map((d) => ({ deviceRef: d.id, token: d.token, platform: d.platform, app: "kiorly" })) };
  }
  const org = (await c.query("select name, timezone from organizations where id=$1", [orgId])).rows[0] as { name: string; timezone?: string } | undefined;
  const variables: Record<string, string> = { org: String(org?.name ?? "").slice(0, 120) };
  if (purpose === "APPOINTMENT_REMINDER") {
    const b = (await c.query("select starts_at from bookings where id=$1", [i.data.bookingId ?? ""])).rows[0] as { starts_at?: Date } | undefined;
    if (!b?.starts_at) return { req: null, reason: "TEMPLATE_VARIABLE_MISSING" };
    Object.assign(variables, fmt(new Date(b.starts_at).toISOString(), org?.timezone || "Africa/Cairo"));
  }
  if (purpose === "REVIEW_INVITATION" && typeof i.data.surveyToken === "string") variables.link = i.data.surveyToken; // sv1 token (contracts 1.63.0 linkToken, up to 256); the hub adds its survey base
  if (purpose === "WAITLIST_OFFER") {
    if (typeof i.data.startsAt !== "string") return { req: null, reason: "TEMPLATE_VARIABLE_MISSING" };
    Object.assign(variables, fmt(i.data.startsAt, org?.timezone || "Africa/Cairo"));
  }
  const bad = checkTemplateVariables(templateKey, purpose, variables); if (bad) return { req: null, reason: bad.code };
  const link = DEEP_LINK[purpose]; const ref = link ? i.data[link.refKey] : undefined;
  const ch = HUB_CHANNEL[i.channel];
  const req: commsClient.CommsRequest = {
    idempotencyKey: safeKey(dryRun ? `${i.idempotencyKey}:shadow` : i.idempotencyKey), orgId, purpose, templateKey, recipient, variables, // no locale: the hub uses the recipient's own preference, else the market default
    consent: { basis: purpose === "SAFETY_ALERT" ? "SAFETY" : CONSENTED.has(purpose) ? "CONSENT" : "TRANSACTIONAL" }, ...(ch ? { channels: [ch] } : {}), ...(dryRun ? { dryRun: true } : {}), /* offers, reminders and invitations are queued only for patients who agreed (engagement.ts) */
    ...(link ? { deepLink: { kind: link.kind, ...(ref ? { ref: String(ref).slice(0, 128) } : {}) } } : {}),
  };
  const problem = commsClient.localProblem(req); return problem ? { req: null, reason: problem } : { req };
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
        const built = await db.tenant(i.orgId, (c) => buildRequest(c, i.orgId!, i, mode === "shadow")).catch(() => ({ req: null, reason: "BUILD_FAILED" }));
        const req = built.req;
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
      // S02/S07/S08: a patient's opt-out (marketing or all non-essential) stops offers, reminders and invitations; a lifted opt-out restores the recorded consent
      if (ev.type === "CommunicationOptOutRecorded" && typeof ev.data.recipientRef === "string")
        await c.query("update patient_messaging_consent set opted_out=$3 where org_id=$1 and patient_key=$2", [orgId, ev.data.recipientRef, ev.data.lifted !== true]);
      const dead = Array.isArray(ev.data.deadDeviceRefs) ? (ev.data.deadDeviceRefs as unknown[]).filter((x): x is string => typeof x === "string") : [];
      if (dead.length) await c.query("update push_devices set revoked_at=now() where org_id=$1 and id = any($2) and revoked_at is null", [orgId, dead]);
      await audit(c, orgId, "kiorex-comms", `COMMS_${ev.type.replace("Communication", "").toUpperCase()}`, "communication", String(ev.data.communicationId ?? ev.data.idempotencyKey ?? ev.eventId), { devicesRevoked: dead.length });
      return { status: "APPLIED" as const };
    });
  }
  return { hubRouted, receiveCommsStatus, commsStore: store, commsMode: (orgId: string) => commsModeOf(db, orgId) };
}
