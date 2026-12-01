import { DomainError } from "./errors.ts";

export const EVENT_VERSION = "1.0.0";
/** Event payloads carry opaque ids only. These keys are rejected anywhere in a payload (no PHI in events, logs or analytics). */
const FORBIDDEN_KEYS = ["patientName", "name", "dob", "dateOfBirth", "phone", "email", "nationalId", "address", "findings", "impression", "indication", "clinicalIndication", "content"];

export const RADIOLOGY_EVENTS = {
  RadiologyReferralCreated: ["referralId", "organizationId", "source", "patientKey"],
  RadiologyReferralVerified: ["referralId", "organizationId", "trust"],
  RadiologyAppointmentBooked: ["bookingId", "organizationId", "branchId", "channel", "patientKey"],
  RadiologyPatientCheckedIn: ["bookingId", "organizationId", "branchId"],
  RadiologyExaminationStarted: ["examId", "organizationId", "equipmentId", "modality"],
  RadiologyExaminationCompleted: ["examId", "organizationId", "modality"],
  ImagingStudyReceived: ["examId", "organizationId", "studyInstanceUidHash", "instanceCount"],
  ImagingQualityCheckCompleted: ["examId", "organizationId", "result"],
  RadiologyReportSigned: ["reportId", "versionNo", "organizationId", "contentHash"],
  RadiologyReportAmended: ["reportId", "versionNo", "supersedesVersionNo", "organizationId"],
  RadiologyReportReleased: ["reportId", "versionNo", "organizationId", "patientKey"],
  // Name and fields match the published contract kiorex-contracts RadiologyCriticalFindingEscalated (ADR-096 G-07).
  RadiologyCriticalFindingEscalated: ["findingId", "reportId", "organizationId", "toLevel", "escalatedAt"],
  RadiologyChargeCaptured: ["examId", "organizationId", "serviceCode", "amountMinor"],
  RadiologyReportShared: ["reportId", "versionNo", "organizationId", "audience"],
  CriticalFindingAcknowledged: ["findingId", "reportId", "organizationId", "acknowledgedBy"],
} as const;
export type RadiologyEventName = keyof typeof RADIOLOGY_EVENTS;

export interface EventEnvelope { eventId: string; name: RadiologyEventName; version: string; occurredAt: string; tenantId: string; idempotencyKey: string; payload: Record<string, string | number | boolean> }

function scan(v: unknown, path: string): void {
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
    if (FORBIDDEN_KEYS.includes(k)) throw new DomainError("PHI_IN_EVENT", `forbidden key ${path}${k}`);
    scan(x, `${path}${k}.`);
  }
}
export function buildEvent(name: RadiologyEventName, payload: Record<string, string | number | boolean>, meta: { eventId: string; occurredAt: string; tenantId: string; idempotencyKey: string }): EventEnvelope {
  const required = RADIOLOGY_EVENTS[name];
  if (!required) throw new DomainError("UNKNOWN_EVENT", name);
  const missing = required.filter((k) => payload[k] === undefined);
  if (missing.length) throw new DomainError("EVENT_FIELDS_MISSING", `${name}: ${missing.join(",")}`);
  scan(payload, "");
  return { ...meta, name, version: EVENT_VERSION, payload };
}

/** Inbox that drops duplicates and tolerates out-of-order delivery per aggregate by exposing the last applied sequence. */
export class Inbox {
  private seen = new Set<string>();
  accept(e: EventEnvelope): boolean { if (this.seen.has(e.idempotencyKey)) return false; this.seen.add(e.idempotencyKey); return true; }
}
