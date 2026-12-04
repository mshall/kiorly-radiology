import * as contracts from "@kiorex/contracts";
import { contractPortFrom } from "@kiorly/vertical-framework";
import type { AggregateMap, ContractPort } from "@kiorly/vertical-framework";

/** @kiorex/contracts (vendored) behind the vertical framework's ContractPort: the shared KVF builder (S24 merge, same as Kiorly Dental). */
export const contractPort: ContractPort = contractPortFrom(contracts as never);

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
