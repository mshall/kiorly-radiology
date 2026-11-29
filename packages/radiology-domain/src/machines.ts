import type { MachineDef } from "./state-machine.ts";

/** Referral: trust and fulfilment of the digital order. Not booking, not clinical, not payment. */
export type ReferralState = "DRAFT" | "ISSUED" | "UNVERIFIED_EXTERNAL" | "VERIFIED" | "MANUALLY_CONFIRMED" | "PARTIALLY_FULFILLED" | "FULFILLED" | "CANCELLED" | "EXPIRED" | "REJECTED" | "SUPERSEDED";
export type ReferralEvent = "issue" | "receive_external" | "verify" | "confirm_manually" | "reject" | "fulfil_part" | "fulfil_all" | "cancel" | "expire" | "supersede";
export const referralMachine: MachineDef<ReferralState, ReferralEvent> = {
  name: "referral", initial: "DRAFT",
  terminal: ["FULFILLED", "CANCELLED", "EXPIRED", "REJECTED", "SUPERSEDED"],
  transitions: {
    DRAFT: { issue: "ISSUED", receive_external: "UNVERIFIED_EXTERNAL", cancel: "CANCELLED" },
    ISSUED: { verify: "VERIFIED", cancel: "CANCELLED", expire: "EXPIRED", supersede: "SUPERSEDED", reject: "REJECTED" },
    UNVERIFIED_EXTERNAL: { confirm_manually: "MANUALLY_CONFIRMED", reject: "REJECTED", cancel: "CANCELLED", expire: "EXPIRED" },
    VERIFIED: { fulfil_part: "PARTIALLY_FULFILLED", fulfil_all: "FULFILLED", cancel: "CANCELLED", expire: "EXPIRED", supersede: "SUPERSEDED" },
    MANUALLY_CONFIRMED: { fulfil_part: "PARTIALLY_FULFILLED", fulfil_all: "FULFILLED", cancel: "CANCELLED", expire: "EXPIRED" },
    PARTIALLY_FULFILLED: { fulfil_part: "PARTIALLY_FULFILLED", fulfil_all: "FULFILLED", cancel: "CANCELLED", expire: "EXPIRED" },
  },
};

/** Booking: the appointment only. Radiology is NOT the system of record for Clinic appointments (ADR-005); this is Radiology's own bookings. */
export type BookingState = "REQUESTED" | "CONFIRMED" | "CHECKED_IN" | "COMPLETED" | "NO_SHOW" | "CANCELLED" | "RESCHEDULED" | "REJECTED";
export type BookingEvent = "confirm" | "reject" | "check_in" | "complete" | "mark_no_show" | "cancel" | "reschedule";
export const bookingMachine: MachineDef<BookingState, BookingEvent> = {
  name: "booking", initial: "REQUESTED",
  terminal: ["COMPLETED", "NO_SHOW", "CANCELLED", "RESCHEDULED", "REJECTED"],
  transitions: {
    REQUESTED: { confirm: "CONFIRMED", reject: "REJECTED", cancel: "CANCELLED" },
    CONFIRMED: { check_in: "CHECKED_IN", mark_no_show: "NO_SHOW", cancel: "CANCELLED", reschedule: "RESCHEDULED" },
    CHECKED_IN: { complete: "COMPLETED", cancel: "CANCELLED" },
  },
};

/** Examination: the clinical and technical work on one ordered procedure. */
export type ExamState = "AWAITING_SCREENING" | "SCREENING_HOLD" | "IDENTITY_HOLD" | "SCREENED" | "SCHEDULED_ON_EQUIPMENT" | "RESCHEDULE_REQUIRED" | "IN_PROGRESS" | "ACQUIRED" | "INCOMPLETE" | "TRANSFER_FAILED" | "STUDY_HOLD" | "IMAGES_RECEIVED" | "QC_PASSED" | "QC_FAILED" | "REPEAT_REQUIRED" | "REJECTED_BY_CLINICIAN" | "DUPLICATE" | "CANCELLED";
export type ExamEvent = "hold_screening" | "clear_screening" | "flag_identity_mismatch" | "resolve_identity" | "schedule_equipment" | "equipment_breakdown" | "start" | "complete_acquisition" | "mark_incomplete" | "transfer_failed" | "retry_transfer" | "study_mismatch" | "resolve_study" | "images_received" | "qc_pass" | "qc_fail" | "order_repeat" | "reject" | "mark_duplicate" | "cancel";
export const examMachine: MachineDef<ExamState, ExamEvent> = {
  name: "exam", initial: "AWAITING_SCREENING",
  terminal: ["QC_PASSED", "REJECTED_BY_CLINICIAN", "DUPLICATE", "CANCELLED"],
  transitions: {
    AWAITING_SCREENING: { hold_screening: "SCREENING_HOLD", clear_screening: "SCREENED", flag_identity_mismatch: "IDENTITY_HOLD", reject: "REJECTED_BY_CLINICIAN", mark_duplicate: "DUPLICATE", cancel: "CANCELLED" },
    SCREENING_HOLD: { clear_screening: "SCREENED", reject: "REJECTED_BY_CLINICIAN", cancel: "CANCELLED" },
    IDENTITY_HOLD: { resolve_identity: "AWAITING_SCREENING", cancel: "CANCELLED" },
    SCREENED: { schedule_equipment: "SCHEDULED_ON_EQUIPMENT", flag_identity_mismatch: "IDENTITY_HOLD", cancel: "CANCELLED", reject: "REJECTED_BY_CLINICIAN" },
    SCHEDULED_ON_EQUIPMENT: { start: "IN_PROGRESS", equipment_breakdown: "RESCHEDULE_REQUIRED", flag_identity_mismatch: "IDENTITY_HOLD", cancel: "CANCELLED" },
    RESCHEDULE_REQUIRED: { schedule_equipment: "SCHEDULED_ON_EQUIPMENT", cancel: "CANCELLED" },
    IN_PROGRESS: { complete_acquisition: "ACQUIRED", mark_incomplete: "INCOMPLETE", equipment_breakdown: "INCOMPLETE" },
    INCOMPLETE: { order_repeat: "REPEAT_REQUIRED", cancel: "CANCELLED" },
    ACQUIRED: { images_received: "IMAGES_RECEIVED", transfer_failed: "TRANSFER_FAILED", study_mismatch: "STUDY_HOLD" },
    STUDY_HOLD: { resolve_study: "ACQUIRED", cancel: "CANCELLED" },
    TRANSFER_FAILED: { retry_transfer: "ACQUIRED", cancel: "CANCELLED" },
    IMAGES_RECEIVED: { qc_pass: "QC_PASSED", qc_fail: "QC_FAILED", mark_duplicate: "DUPLICATE" },
    QC_FAILED: { order_repeat: "REPEAT_REQUIRED", reject: "REJECTED_BY_CLINICIAN" },
    REPEAT_REQUIRED: { schedule_equipment: "SCHEDULED_ON_EQUIPMENT", cancel: "CANCELLED" },
  },
};

/** Report: one machine per report VERSION. Amendments are new versions, never edits of a signed one. */
export type ReportState = "UNASSIGNED" | "ASSIGNED" | "DRAFT" | "IN_REVIEW" | "SIGNED" | "RELEASED" | "SUPERSEDED" | "ENTERED_IN_ERROR";
export type ReportEvent = "assign" | "start_draft" | "submit_review" | "return_to_draft" | "sign" | "release" | "supersede" | "withdraw";
export const reportMachine: MachineDef<ReportState, ReportEvent> = {
  name: "report", initial: "UNASSIGNED",
  terminal: ["SUPERSEDED", "ENTERED_IN_ERROR"],
  transitions: {
    UNASSIGNED: { assign: "ASSIGNED" },
    ASSIGNED: { start_draft: "DRAFT", assign: "ASSIGNED" },
    DRAFT: { submit_review: "IN_REVIEW", sign: "SIGNED" },
    IN_REVIEW: { return_to_draft: "DRAFT", sign: "SIGNED" },
    SIGNED: { release: "RELEASED", supersede: "SUPERSEDED", withdraw: "ENTERED_IN_ERROR" },
    RELEASED: { supersede: "SUPERSEDED", withdraw: "ENTERED_IN_ERROR" },
  },
};

/** Payment: mirror of Kiorly Pay (and insurance) outcomes. Pay owns the money; Radiology never moves it. */
export type PaymentState = "UNPAID" | "DEPOSIT_PAID" | "PAID" | "FAILED" | "INSURANCE_PENDING" | "INSURANCE_APPROVED" | "INSURANCE_REJECTED" | "PARTIALLY_REFUNDED" | "REFUNDED";
export type PaymentEvent = "pay_deposit" | "pay_full" | "payment_failed" | "retry" | "submit_insurance" | "insurance_approve" | "insurance_reject" | "refund_part" | "refund_full";
export const paymentMachine: MachineDef<PaymentState, PaymentEvent> = {
  name: "payment", initial: "UNPAID",
  terminal: ["REFUNDED"],
  transitions: {
    UNPAID: { pay_deposit: "DEPOSIT_PAID", pay_full: "PAID", payment_failed: "FAILED", submit_insurance: "INSURANCE_PENDING" },
    FAILED: { retry: "UNPAID" },
    DEPOSIT_PAID: { pay_full: "PAID", refund_part: "PARTIALLY_REFUNDED", refund_full: "REFUNDED" },
    INSURANCE_PENDING: { insurance_approve: "INSURANCE_APPROVED", insurance_reject: "INSURANCE_REJECTED" },
    INSURANCE_REJECTED: { retry: "UNPAID" },
    INSURANCE_APPROVED: { pay_full: "PAID", refund_part: "PARTIALLY_REFUNDED" },
    PAID: { refund_part: "PARTIALLY_REFUNDED", refund_full: "REFUNDED" },
    PARTIALLY_REFUNDED: { refund_part: "PARTIALLY_REFUNDED", refund_full: "REFUNDED" },
  },
};
