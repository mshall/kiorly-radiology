import { EVENT_SCHEMAS, signWebhook, validateEvent } from "@kiorex/contracts";
import type { AggregateMap, ContractPort } from "@kiorly/vertical-framework";

/** @kiorex/contracts (pinned 1.36.0, vendored) behind the vertical framework's ContractPort. */
export const contractPort: ContractPort = {
  dataFields: (t) => { const s = (EVENT_SCHEMAS as Record<string, { properties?: { data?: { properties?: Record<string, unknown> } } }>)[t]; return s ? Object.keys(s.properties?.data?.properties ?? {}) : null; },
  validate: (t, e) => { const r = validateEvent(t, e) as { valid: boolean; errors?: string[] }; return r.valid ? { valid: true } : { valid: false, errors: r.errors ?? [] }; },
  sign: (i) => signWebhook({ secret: i.secret, body: i.body, eventType: i.eventType, eventId: i.eventId, ...(i.clientKey ? { clientKey: i.clientKey } : {}) }),
};

/** Contract aggregate per Radiology event (contracts 1.19.0 and 1.26.0). */
export const RADIOLOGY_AGGREGATES: AggregateMap = {
  RadiologyReferralCreated: ["RadiologyReferral", "referralId"], RadiologyReferralVerified: ["RadiologyReferral", "referralId"],
  RadiologyAppointmentBooked: ["RadiologyBooking", "bookingId"], RadiologyPatientCheckedIn: ["RadiologyBooking", "bookingId"],
  RadiologyExaminationStarted: ["RadiologyExam", "examId"], RadiologyExaminationCompleted: ["RadiologyExam", "examId"], ImagingStudyReceived: ["RadiologyExam", "examId"],
  ImagingQualityCheckCompleted: ["RadiologyExam", "examId"], RadiologyChargeCaptured: ["RadiologyExam", "examId"],
  RadiologyReportSigned: ["RadiologyReport", "reportId"], RadiologyReportAmended: ["RadiologyReport", "reportId"], RadiologyReportReleased: ["RadiologyReport", "reportId"],
  RadiologyReportShared: ["RadiologyReport", "reportId"], RadiologyCriticalFindingEscalated: ["RadiologyReport", "reportId"], CriticalFindingAcknowledged: ["RadiologyReport", "reportId"],
};

/**
 * The only types the Kiorex receiver accepts from the signed `radiology` source today (kiorex-platform RADIOLOGY_SOURCE_EVENTS; anything else is answered 403).
 * Everything else stays in the local outbox as LOCAL_ONLY. Widening this list needs the receiver to accept the type first.
 */
export const KIOREX_ROUTED: ReadonlySet<string> = new Set(["RadiologyReportReleased", "RadiologyCriticalFindingEscalated"]);
