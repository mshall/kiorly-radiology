/**
 * Dental domain events. Ids, versions, codes and hashes only: never names, notes, findings or measurements (no PHI).
 * Phase 0: emitted to the product outbox only; they are not in @kiorex/contracts until a consumer exists (no Kiorex consumer yet).
 */
export const DENTAL_EVENTS = {
  DentalExamSigned: { version: "1.0.0", fields: ["examId", "chartId", "patientRef", "version", "sealSha256", "signedAt"] },
  DentalTreatmentPlanAccepted: { version: "1.0.0", fields: ["planId", "patientRef", "version", "acceptedDigest", "acceptedAt"] },
  DentalTreatmentItemCompleted: { version: "1.0.0", fields: ["planId", "itemId", "procedureCode", "completedAt"] },
  DentalWorkOrderStateChanged: { version: "1.0.0", fields: ["workOrderId", "vendorId", "state", "at"] },
  DentalSterilizationRecallRaised: { version: "1.0.0", fields: ["cycleId", "sterilizerId", "affectedCycles", "exposedVisitCount", "at"] },
  DentalImagingRequested: { version: "1.0.0", fields: ["requestId", "patientRef", "modalityCode", "route", "at"] },
} as const;
export type DentalEventName = keyof typeof DENTAL_EVENTS;
