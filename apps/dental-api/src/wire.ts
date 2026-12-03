import { EVENT_SCHEMAS, signWebhook, validateEvent } from "@kiorex/contracts";
import type { AggregateMap, ContractPort } from "@kiorly/vertical-framework";

/** @kiorex/contracts (pinned 1.35.0, vendored) behind the vertical framework's ContractPort. */
export const contractPort: ContractPort = {
  dataFields: (t) => { const s = (EVENT_SCHEMAS as Record<string, { properties?: { data?: { properties?: Record<string, unknown> } } }>)[t]; return s ? Object.keys(s.properties?.data?.properties ?? {}) : null; },
  validate: (t, e) => { const r = validateEvent(t, e) as { valid: boolean; errors?: string[] }; return r.valid ? { valid: true } : { valid: false, errors: r.errors ?? [] }; },
  sign: (i) => signWebhook({ secret: i.secret, body: i.body, eventType: i.eventType, eventId: i.eventId, ...(i.clientKey ? { clientKey: i.clientKey } : {}) }),
};

/** Contract aggregate per Dental event (contracts 1.26.0). */
export const DENTAL_AGGREGATES: AggregateMap = {
  DentalExamSigned: ["DentalExam", "examId"], DentalTreatmentPlanAccepted: ["DentalTreatmentPlan", "planId"], DentalTreatmentItemCompleted: ["DentalTreatmentPlan", "planId"],
  DentalWorkOrderStateChanged: ["DentalWorkOrder", "workOrderId"], DentalSterilizationRecallRaised: ["DentalSterilizationCycle", "cycleId"], DentalImagingRequested: ["DentalImagingRequest", "requestId"],
  DentalAppointmentStateChanged: ["DentalAppointment", "appointmentId"], DentalConsentSigned: ["DentalConsent", "consentId"], DentalInvoiceIssued: ["DentalInvoice", "invoiceId"],
  DentalPaymentRecorded: ["DentalInvoice", "invoiceId"], DentalPrescriptionIssued: ["DentalPrescription", "prescriptionId"],
};

/**
 * Types a Kiorex receiver accepts from Kiorly Dental. Empty today: kiorex-platform has no dental webhook source, so every Dental event stays in the local outbox
 * (LOCAL_ONLY) instead of piling up as PENDING with nowhere to go. Adding a type here needs the receiver first.
 */
export const KIOREX_ROUTED: ReadonlySet<string> = new Set<string>();
