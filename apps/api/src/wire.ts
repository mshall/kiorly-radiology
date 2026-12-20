import * as contracts from "@kiorly/contracts";
import { contractPortFrom } from "@kiorly/vertical-framework";
import type { AggregateMap, ContractPort } from "@kiorly/vertical-framework";

/** @kiorly/contracts (vendored) behind the vertical framework's ContractPort: the shared KVF builder (S24 merge, same as Kiorly Dental). */
export const contractPort: ContractPort = contractPortFrom(contracts as never);

/** Contract aggregate per Radiology event (contracts 1.19.0 and 1.26.0). */
export const RADIOLOGY_AGGREGATES: AggregateMap = {
  RadiologyReferralCreated: ["RadiologyReferral", "referralId"], RadiologyReferralVerified: ["RadiologyReferral", "referralId"],
  RadiologyAppointmentBooked: ["RadiologyBooking", "bookingId"], RadiologyPatientCheckedIn: ["RadiologyBooking", "bookingId"],
  RadiologyExaminationStarted: ["RadiologyExam", "examId"], RadiologyExaminationCompleted: ["RadiologyExam", "examId"], ImagingStudyReceived: ["RadiologyExam", "examId"],
  ImagingQualityCheckCompleted: ["RadiologyExam", "examId"], RadiologyChargeCaptured: ["RadiologyExam", "examId"],
  RadiologyReportSigned: ["RadiologyReport", "reportId"], RadiologyReportAmended: ["RadiologyReport", "reportId"], RadiologyReportReleased: ["RadiologyReport", "reportId"],
  RadiologyReportShared: ["RadiologyReport", "reportId"], RadiologyCriticalFindingEscalated: ["RadiologyReport", "reportId"], CriticalFindingAcknowledged: ["RadiologyReport", "reportId"],
  // OB-29 (contracts 1.72.0): S12 register changes, behind radiology.credential_events (launch-locked OFF)
  ProviderCredentialStatusChanged: ["ProviderCredential", "evidenceId"],
};

/**
 * The only types the Kiorly receiver accepts from the signed `radiology` source today (kiorly-marketplace RADIOLOGY_SOURCE_EVENTS; anything else is answered 403).
 * Everything else stays in the local outbox as LOCAL_ONLY. Widening this list needs the receiver to accept the type first.
 */
export const MARKETPLACE_ROUTED: ReadonlySet<string> = new Set(["RadiologyReportReleased", "RadiologyCriticalFindingEscalated"]);

/**
 * Contracts 1.56.0 cross-product vertical events Radiology emits, queued for Kiorly (consumers since 1.59.0) only while the catalogued, launch-locked flag
 * radiology.vertical_events is ON for the organisation (contracts 1.64.0, gate VE-WC: wc-e2e proves the Kiorly consumers, plus founder approval). It
 * replaces the earlier KX_EMIT_VERTICAL_EVENTS switch. Off, they stay in the local outbox as LOCAL_ONLY; the state change never depends on it.
 */
export const FLAG_VERTICAL_EVENTS = "radiology.vertical_events";
export const VERTICAL_EVENT_TYPES = ["VerticalBookingHeld", "VerticalBookingHoldResolved", "FormSubmitted", "InsuranceClaimStateChanged"] as const;
export const verticalRoutedWhen = (on: boolean): ReadonlySet<string> => (on ? new Set(VERTICAL_EVENT_TYPES) : new Set());
