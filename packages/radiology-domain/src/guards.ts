import type { BookingState, ExamState, PaymentState, ReferralState, ReportState } from "./machines.ts";
import type { TrustLevel } from "./referral.ts";

export interface StartExamInput {
  referral: { state: ReferralState; trust: TrustLevel } | null;
  /** Walk-in with no referral: allowed only where the country policy lists the modality for self-booking AND the centre enables walk-ins. */
  walkInAllowedForModality: boolean;
  /** Referral trust levels the organisation accepts. Default: attested and manually confirmed; never UNVERIFIED_EXTERNAL. */
  acceptedTrust?: TrustLevel[];
  booking: BookingState;
  exam: ExamState;
  patientIdentityConfirmed: boolean;
  screeningDecision: "CLEARED" | "CLEARED_WITH_CONDITIONS" | "NOT_CLEARED" | null;
  equipmentBlockers: string[];
  /** Deliberately accepted and ignored: payment state is never a clinical gate. */
  payment?: PaymentState;
}

/** Cross-machine guard evaluated before the exam machine's `start`. Payment appears in the input only to prove it is ignored. */
export function canStartExamination(i: StartExamInput): { allowed: boolean; blockers: string[] } {
  const b: string[] = [];
  const accepted = i.acceptedTrust ?? ["DIGITAL_ATTESTED", "MANUALLY_CONFIRMED"];
  if (i.referral) {
    if (!["VERIFIED", "MANUALLY_CONFIRMED", "PARTIALLY_FULFILLED"].includes(i.referral.state)) b.push("REFERRAL_NOT_ACTIVE");
    if (!accepted.includes(i.referral.trust)) b.push("REFERRAL_TRUST_NOT_ACCEPTED");
  } else if (!i.walkInAllowedForModality) b.push("REFERRAL_REQUIRED");
  if (i.booking !== "CHECKED_IN") b.push("PATIENT_NOT_CHECKED_IN");
  if (i.exam !== "SCHEDULED_ON_EQUIPMENT") b.push("EXAM_NOT_SCHEDULED_ON_EQUIPMENT");
  if (!i.patientIdentityConfirmed) b.push("PATIENT_IDENTITY_NOT_CONFIRMED");
  if (i.screeningDecision !== "CLEARED" && i.screeningDecision !== "CLEARED_WITH_CONDITIONS") b.push("SCREENING_NOT_CLEARED_BY_CLINICIAN");
  for (const e of i.equipmentBlockers) b.push(`EQUIPMENT:${e}`);
  return { allowed: b.length === 0, blockers: b };
}

export interface ReleaseInput { report: ReportState; payment: PaymentState; releaseRequiresPayment: boolean; criticalFinding: boolean; sealValid: boolean }
/**
 * Release to the patient. Payment can gate routine release only when the organisation set the policy (default off);
 * it never delays communication of a critical finding to the clinician.
 */
export function canReleaseReport(i: ReleaseInput): { allowed: boolean; blockers: string[] } {
  const b: string[] = [];
  if (i.report !== "SIGNED") b.push("REPORT_NOT_SIGNED");
  if (!i.sealValid) b.push("SEAL_INVALID");
  if (i.releaseRequiresPayment && !i.criticalFinding && !["PAID", "INSURANCE_APPROVED"].includes(i.payment)) b.push("PAYMENT_POLICY");
  return { allowed: b.length === 0, blockers: b };
}
