import { DomainError } from "./errors.ts";
import { MODALITIES } from "./modalities.ts";
import type { ModalityId } from "./modalities.ts";

export type ScreeningSeverity = "REVIEW" | "BLOCK_UNTIL_PHYSICIAN";
export interface ScreeningRule {
  id: string;
  modalities: ModalityId[] | "ALL";
  questionKey: string;
  /** The answer that triggers the flag. */
  triggerAnswer: "YES" | "NO" | "UNKNOWN_OR_YES";
  severity: ScreeningSeverity;
  /** Clinical review sign-off id. A rule without one is inactive (fail-safe). */
  clinicallyReviewedBy: string | null;
}
export type Answer = "YES" | "NO" | "UNKNOWN";

export interface ScreeningEvaluation {
  flags: { ruleId: string; severity: ScreeningSeverity; questionKey: string }[];
  /** The software never clears an examination. Literal false, always. */
  autoCleared: false;
  requiresClinicianDecision: true;
  /** Questions the modality needs that have no clinically reviewed rule, so a human must screen manually. */
  unreviewedCoverageGaps: string[];
  requiresPhysician: boolean;
}

/** Screening questions every examination of this modality must answer (exported so worklists can show the form). */
export const REQUIRED_QUESTIONS = (m: ModalityId): string[] => {
  const d = MODALITIES[m]; const q: string[] = [];
  if (d.pregnancyScreening) q.push("pregnancy");
  if (d.contrastPossible) q.push("contrast_allergy", "renal_function");
  if (d.mriSafetyScreening) q.push("implant_mri_safety");
  return q;
};

export function evaluateScreening(modality: ModalityId, answers: Record<string, Answer>, rules: ScreeningRule[]): ScreeningEvaluation {
  const active = rules.filter((r) => r.clinicallyReviewedBy && (r.modalities === "ALL" || r.modalities.includes(modality)));
  const flags: ScreeningEvaluation["flags"] = [];
  for (const r of active) {
    const a = answers[r.questionKey] ?? "UNKNOWN";
    const hit = r.triggerAnswer === "UNKNOWN_OR_YES" ? a !== "NO" : r.triggerAnswer === a;
    if (hit) flags.push({ ruleId: r.id, severity: r.severity, questionKey: r.questionKey });
  }
  const covered = new Set(active.map((r) => r.questionKey));
  const gaps = REQUIRED_QUESTIONS(modality).filter((q) => !covered.has(q) || answers[q] === undefined);
  return { flags, autoCleared: false, requiresClinicianDecision: true, unreviewedCoverageGaps: gaps, requiresPhysician: flags.some((f) => f.severity === "BLOCK_UNTIL_PHYSICIAN") || gaps.length > 0 };
}

export interface Clinician { userId: string; role: "RADIOLOGIST" | "SCREENING_CLINICIAN" | "RADIOGRAPHER" | "RECEPTIONIST" | "SYSTEM"; credentialVerified: boolean }
export interface ScreeningDecision { decision: "CLEARED" | "CLEARED_WITH_CONDITIONS" | "NOT_CLEARED"; by: string; at: string; reason: string; labResultRefs: string[] }

/** Human decision only. Lab values (e.g. renal function) are referenced for the clinician and never evaluated into a clearance here. */
export function recordScreeningDecision(ev: ScreeningEvaluation, c: Clinician, decision: ScreeningDecision["decision"], reason: string, now: string, labResultRefs: string[] = []): ScreeningDecision {
  if (c.role === "SYSTEM" || c.role === "RECEPTIONIST") throw new DomainError("NOT_A_CLINICIAN", "screening is decided by a credentialed clinician");
  if (!c.credentialVerified) throw new DomainError("CREDENTIAL_NOT_VERIFIED", "clinician credential is not verified");
  if (ev.requiresPhysician && c.role !== "RADIOLOGIST" && c.role !== "SCREENING_CLINICIAN") throw new DomainError("PHYSICIAN_REQUIRED", "flagged or uncovered screening needs a radiologist or screening clinician");
  if (!reason.trim()) throw new DomainError("REASON_REQUIRED", "record the clinical reasoning");
  return { decision, by: c.userId, at: now, reason, labResultRefs };
}

// ------------------------------------------------------------------------------------------------ R05 contrast safety (safety rule, ADR-025: never a flag)
/**
 * The centre's contrast thresholds, approved by its radiologist (human input; Kiorly ships none). Without an approved policy every contrast exam stops.
 * eGFR in mL/min/1.73 m2: below `egfrStopBelow` stops, below `egfrReviewBelow` needs the radiologist's decision too; a result older than `egfrMaxAgeDays` counts as missing.
 */
export interface ContrastPolicy { egfrStopBelow: number; egfrReviewBelow: number; egfrMaxAgeDays: number; approvedBy: string; approvedAt: string }
export interface Premedication { drug: string; dose: string; givenAt: string; by: string }
export interface ContrastFacts {
  planned: boolean;
  egfr?: { value: number; measuredAt: string; labResultRef?: string };
  /** Known allergy or previous reaction to contrast media. */ allergy: Answer; priorReaction?: Answer;
  premedication?: Premedication[];
}
export type ContrastStop = "THRESHOLDS_NOT_APPROVED" | "EGFR_MISSING" | "EGFR_OUTDATED" | "EGFR_BELOW_STOP" | "EGFR_BELOW_REVIEW" | "CONTRAST_ALLERGY" | "ALLERGY_UNKNOWN" | "PRIOR_REACTION";
export interface ContrastSafety { status: "NOT_PLANNED" | "NO_STOP" | "STOP_RADIOLOGIST_DECIDES"; stops: ContrastStop[]; egfrAgeDays: number | null; autoCleared: false }

export function checkContrastPolicy(p: ContrastPolicy): void {
  if (!(p.egfrStopBelow > 0 && p.egfrStopBelow <= p.egfrReviewBelow && p.egfrReviewBelow <= 120)) throw new DomainError("INVALID_CONFIG", "eGFR thresholds: 0 < stop <= review <= 120");
  if (!Number.isInteger(p.egfrMaxAgeDays) || p.egfrMaxAgeDays < 1 || p.egfrMaxAgeDays > 365) throw new DomainError("INVALID_CONFIG", "eGFR result age must be 1 to 365 days");
  if (!p.approvedBy?.trim() || !Number.isFinite(Date.parse(p.approvedAt))) throw new DomainError("INVALID_CONFIG", "the centre's radiologist approves the thresholds (approvedBy, approvedAt)");
}
/**
 * Contrast safety for one exam. The software never clears: it only stops (STOP_RADIOLOGIST_DECIDES) or finds no stop; the screening decision stays a
 * human's. Missing, stale or low renal function, a known or unknown allergy, a previous reaction, or no approved policy all stop the exam.
 */
export function contrastSafety(f: ContrastFacts, policy: ContrastPolicy | null, now: string): ContrastSafety {
  if (!f.planned) return { status: "NOT_PLANNED", stops: [], egfrAgeDays: null, autoCleared: false };
  const stops: ContrastStop[] = [];
  let age: number | null = null;
  if (!policy) stops.push("THRESHOLDS_NOT_APPROVED");
  if (!f.egfr) stops.push("EGFR_MISSING");
  else {
    if (!Number.isFinite(f.egfr.value) || f.egfr.value < 0 || f.egfr.value > 250) throw new DomainError("INVALID_INPUT", "eGFR must be a number between 0 and 250");
    age = Math.floor((Date.parse(now) - Date.parse(f.egfr.measuredAt)) / 86_400_000);
    if (!Number.isFinite(age) || age < 0) throw new DomainError("INVALID_INPUT", "the eGFR date must be in the past");
    if (policy && age > policy.egfrMaxAgeDays) stops.push("EGFR_OUTDATED");
    else if (policy && f.egfr.value < policy.egfrStopBelow) stops.push("EGFR_BELOW_STOP");
    else if (policy && f.egfr.value < policy.egfrReviewBelow) stops.push("EGFR_BELOW_REVIEW");
  }
  if (f.allergy === "YES") stops.push("CONTRAST_ALLERGY"); else if (f.allergy !== "NO") stops.push("ALLERGY_UNKNOWN");
  if (f.priorReaction === "YES") stops.push("PRIOR_REACTION");
  for (const m of f.premedication ?? []) if (!m.drug?.trim() || !m.dose?.trim() || !m.by?.trim() || !Number.isFinite(Date.parse(m.givenAt))) throw new DomainError("INVALID_INPUT", "premedication needs drug, dose, time and who gave it");
  return { status: stops.length ? "STOP_RADIOLOGIST_DECIDES" : "NO_STOP", stops, egfrAgeDays: age, autoCleared: false };
}
