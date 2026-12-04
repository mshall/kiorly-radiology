import { DomainError } from "./errors.ts";
import type { ModalityId } from "./modalities.ts";

/**
 * R02 structured reporting: a coded assessment (BI-RADS, TI-RADS, LI-RADS, Lung-RADS) kept inside the sealed report content, and the follow-up the
 * centre's OWN approved rules attach to a category. Kiorly ships only the category codes of each published scheme, no clinical wording and no
 * follow-up advice: a category without an approved centre rule creates nothing (built-in clinical content stays off until the E-10 review).
 */
export type Scheme = "BIRADS" | "TIRADS" | "LIRADS" | "LUNGRADS";
export const SCHEMES: Readonly<Record<Scheme, { modalities: readonly ModalityId[]; categories: readonly string[]; lateral: boolean }>> = {
  BIRADS: { modalities: ["MAMMO", "US", "MRI"], categories: ["0", "1", "2", "3", "4A", "4B", "4C", "5", "6"], lateral: true },
  TIRADS: { modalities: ["US", "DOPPLER"], categories: ["TR1", "TR2", "TR3", "TR4", "TR5"], lateral: true },
  LIRADS: { modalities: ["CT", "MRI", "US"], categories: ["LR-NC", "LR-1", "LR-2", "LR-3", "LR-4", "LR-5", "LR-M", "LR-TIV"], lateral: false },
  LUNGRADS: { modalities: ["CT"], categories: ["0", "1", "2", "3", "4A", "4B", "4X"], lateral: false },
};
export type Laterality = "LEFT" | "RIGHT" | "BILATERAL";
export interface StructuredAssessment { scheme: Scheme; category: string; laterality?: Laterality; lesionCount?: number }

/** Checks a coded assessment against the scheme and the exam's modality. */
export function checkStructured(s: StructuredAssessment, modality: ModalityId): StructuredAssessment {
  const d = SCHEMES[s?.scheme as Scheme]; if (!d) throw new DomainError("INVALID_INPUT", `scheme must be one of ${Object.keys(SCHEMES).join(", ")}`);
  if (!d.modalities.includes(modality)) throw new DomainError("STRUCTURED_MODALITY_MISMATCH", `${s.scheme} is not used for ${modality}`);
  if (!d.categories.includes(s.category)) throw new DomainError("INVALID_INPUT", `${s.scheme} category must be one of ${d.categories.join(", ")}`);
  if (s.laterality !== undefined && (!d.lateral || !["LEFT", "RIGHT", "BILATERAL"].includes(s.laterality))) throw new DomainError("INVALID_INPUT", `laterality does not apply to ${s.scheme} or is not LEFT, RIGHT or BILATERAL`);
  if (s.lesionCount !== undefined && (!Number.isInteger(s.lesionCount) || s.lesionCount < 0 || s.lesionCount > 50)) throw new DomainError("INVALID_INPUT", "lesionCount must be 0 to 50");
  return { scheme: s.scheme, category: s.category, ...(s.laterality ? { laterality: s.laterality } : {}), ...(s.lesionCount !== undefined ? { lesionCount: s.lesionCount } : {}) };
}

export type FollowupAction = "NONE" | "ROUTINE_SCREENING" | "SHORT_INTERVAL_FOLLOW_UP" | "ADDITIONAL_IMAGING" | "TISSUE_SAMPLING_RECOMMENDED" | "MULTIDISCIPLINARY_REVIEW";
export const FOLLOWUP_ACTIONS: readonly FollowupAction[] = ["NONE", "ROUTINE_SCREENING", "SHORT_INTERVAL_FOLLOW_UP", "ADDITIONAL_IMAGING", "TISSUE_SAMPLING_RECOMMENDED", "MULTIDISCIPLINARY_REVIEW"];
/** A centre's follow-up rule for one category, approved by a named clinician (E-10 human gate). */
export interface FollowupRule { scheme: Scheme; category: string; action: FollowupAction; intervalMonths?: number; modality?: ModalityId; approvedBy: string; approvedAt: string }
export function checkFollowupRules(rules: FollowupRule[]): void {
  if (!Array.isArray(rules)) throw new DomainError("INVALID_CONFIG", "a list of follow-up rules");
  const seen = new Set<string>();
  for (const r of rules) {
    const d = SCHEMES[r.scheme]; if (!d || !d.categories.includes(r.category)) throw new DomainError("INVALID_CONFIG", `unknown scheme or category ${r.scheme} ${r.category}`);
    if (!FOLLOWUP_ACTIONS.includes(r.action)) throw new DomainError("INVALID_CONFIG", `unknown action ${r.action}`);
    if (r.intervalMonths !== undefined && (!Number.isInteger(r.intervalMonths) || r.intervalMonths < 1 || r.intervalMonths > 60)) throw new DomainError("INVALID_CONFIG", "intervalMonths must be 1 to 60");
    if ((r.action === "SHORT_INTERVAL_FOLLOW_UP" || r.action === "ROUTINE_SCREENING") && r.intervalMonths === undefined) throw new DomainError("INVALID_CONFIG", `${r.action} needs intervalMonths`);
    if (!r.approvedBy?.trim() || !Number.isFinite(Date.parse(r.approvedAt))) throw new DomainError("INVALID_CONFIG", "each rule is approved by a named clinician (approvedBy, approvedAt)");
    const k = `${r.scheme}:${r.category}`; if (seen.has(k)) throw new DomainError("INVALID_CONFIG", `two rules for ${k}`); seen.add(k);
  }
}
/** The follow-up the centre's rules attach to this assessment, with its due date from the signing date; null when the centre has no rule or the rule is NONE. */
export function followupFor(s: StructuredAssessment, rules: readonly FollowupRule[], signedAt: string): (FollowupRule & { dueOn: string | null }) | null {
  const r = rules.find((x) => x.scheme === s.scheme && x.category === s.category); if (!r || r.action === "NONE") return null;
  let dueOn: string | null = null;
  if (r.intervalMonths) { const d = new Date(signedAt); d.setUTCMonth(d.getUTCMonth() + r.intervalMonths); dueOn = d.toISOString().slice(0, 10); }
  return { ...r, dueOn };
}
