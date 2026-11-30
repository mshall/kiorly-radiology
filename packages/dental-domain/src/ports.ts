/**
 * Ports the Kiorly Dental Engine (KDE) consumes. Each maps to an engine that already exists; KDE re-implements none of them.
 * Adapters live outside this package (apps/dental-api, Clinic). status: how the existing implementation is reused.
 */
export interface PortSpec { name: string; version: string; existingImplementation: string; contract: string; status: "EXISTS_REUSE" | "EXISTS_EXTEND" | "NOT_BUILT_DEFINE_PORT" }
export const DENTAL_PORTS: readonly PortSpec[] = [
  { name: "ClinicAppointmentPort", version: "1.0.0", existingImplementation: "Kiorly Clinic appointments (system of record, ADR-005), AppointmentSeries for multi-session plans", contract: "Clinic internal API; Kiorex holds via marketplace API", status: "EXISTS_REUSE" },
  { name: "PatientPort", version: "1.0.0", existingImplementation: "Clinic patient registry + Kiorex Passport identity", contract: "Clinic internal", status: "EXISTS_REUSE" },
  { name: "ImagingPort", version: "1.0.0", existingImplementation: "Kiorly Radiology engine: RadiologyReferral, PacsAdapter, edge gateway", contract: "RadiologyReferralIssued/Cancelled/Superseded (contracts 1.19.0)", status: "EXISTS_REUSE" },
  { name: "PrescriptionPort", version: "1.0.0", existingImplementation: "Clinic eRx (erx-core snapshot, signing, QR, cancel/amend)", contract: "PrescriptionIssued / PrescriptionCancelled", status: "EXISTS_REUSE" },
  { name: "PathologyOrderPort", version: "1.0.0", existingImplementation: "Clinic electronic lab order to Kiorly Lab (biopsies only; never dental prosthetic work)", contract: "LabOrderIssued/Cancelled/Superseded (contracts 1.17.0)", status: "EXISTS_REUSE" },
  { name: "ReferralPort", version: "1.0.0", existingImplementation: "Clinic referrals (PT04 pattern, ReferralIssued by consent)", contract: "ReferralIssued", status: "EXISTS_REUSE" },
  { name: "PayPort", version: "1.0.0", existingImplementation: "Kiorly Pay / @kiorex/pay-contract (ledger, idempotent charges, PSP mocks)", contract: "@kiorex/pay-contract", status: "EXISTS_REUSE" },
  { name: "InventoryPort", version: "1.0.0", existingImplementation: "Lab/Pharmacy inventory engine pattern (lots, FEFO, consumption)", contract: "to be published (EXTEND)", status: "EXISTS_EXTEND" },
  { name: "NotificationPort", version: "1.0.0", existingImplementation: "KX-24 messaging (mock providers until go-live)", contract: "@kiorex/contracts/notify", status: "EXISTS_REUSE" },
  { name: "InsurancePort", version: "1.0.0", existingImplementation: "None (insurance engine is Phase 1); KDE keeps its own pre-authorisation status only", contract: "none", status: "NOT_BUILT_DEFINE_PORT" },
  { name: "AuditPort", version: "1.0.0", existingImplementation: "Product audit chain (radiology api audit pattern, Clinic AuditLog)", contract: "internal", status: "EXISTS_REUSE" },
];

export interface ImagingPort { requestReferral(i: { idempotencyKey: string; referralId: string; patientRef: string; modalityCode: string; bodyPart: string; teethFdi: number[]; clinicalIndication: string }): Promise<{ referralRef: string }> }
export interface PathologyOrderPort { issueBiopsyOrder(i: { idempotencyKey: string; patientRef: string; siteDescription: string; orderedBy: string }): Promise<{ labOrderRef: string }> }
export interface PrescriptionPort { startPrescription(i: { encounterRef: string; patientRef: string; prescriberId: string }): Promise<{ draftRef: string }> }
export interface AppointmentPort { bookSession(i: { idempotencyKey: string; patientRef: string; planItemId: string; chairId?: string; start: string; minutes: number }): Promise<{ appointmentRef: string }> }
export interface PayPort { createCharge(i: { idempotencyKey: string; organizationId: string; reference: string; amountMinor: number; currency: string }): Promise<{ chargeId: string }> }
export interface InventoryPort { consume(i: { idempotencyKey: string; itemCode: string; lot: string; quantity: number; patientRef: string }): Promise<{ remaining: number }> }
