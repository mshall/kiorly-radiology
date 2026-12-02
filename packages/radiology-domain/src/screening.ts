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
