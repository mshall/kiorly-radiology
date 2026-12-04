import type { ModalityId } from "./modalities.ts";

/**
 * R01 prior studies: which earlier examinations of the same patient a radiologist should compare with. Ranked by relevance (same procedure code, then same
 * modality, then same body part), then recency; older than the look-back window or later than the current exam never counts. Pure ranking: the API
 * supplies the candidates from this centre's own records (and, once a PACS supports patient-level queries, from the archive).
 */
export interface PriorCandidate { examId: string; modality: ModalityId; procedureCode?: string | null; bodyPart?: string | null; performedAt: string; hasReport: boolean }
export interface CurrentExam { examId: string; modality: ModalityId; procedureCode?: string | null; bodyPart?: string | null; performedAt: string }
export interface RankedPrior extends PriorCandidate { relevance: "SAME_PROCEDURE" | "SAME_MODALITY" | "SAME_BODY_PART" | "OTHER"; ageDays: number }

const RANK = { SAME_PROCEDURE: 0, SAME_MODALITY: 1, SAME_BODY_PART: 2, OTHER: 3 } as const;
/** E20: whether two procedure codes are the same examination. The default is the same code; the API passes the shared terminology (engines Terminology) so
 *  a centre's renamed or differently coded examination maps to the same standard concept. */
export type SameProcedure = (a: string, b: string) => boolean;
export function rankPriors(current: CurrentExam, candidates: readonly PriorCandidate[], o: { lookBackYears?: number; limit?: number; includeOther?: boolean; sameProcedure?: SameProcedure } = {}): RankedPrior[] {
  const now = Date.parse(current.performedAt), cutoff = now - (o.lookBackYears ?? 10) * 365.25 * 86_400_000;
  const norm = (x?: string | null) => (x ?? "").trim().toUpperCase();
  return candidates
    .filter((c) => c.examId !== current.examId && Date.parse(c.performedAt) < now && Date.parse(c.performedAt) >= cutoff)
    .map((c): RankedPrior => {
      const same = !!norm(c.procedureCode) && !!norm(current.procedureCode) && (norm(c.procedureCode) === norm(current.procedureCode) || !!o.sameProcedure?.(c.procedureCode!, current.procedureCode!));
      const relevance = same ? "SAME_PROCEDURE" : c.modality === current.modality ? "SAME_MODALITY" : norm(c.bodyPart) && norm(c.bodyPart) === norm(current.bodyPart) ? "SAME_BODY_PART" : "OTHER";
      return { ...c, relevance, ageDays: Math.floor((now - Date.parse(c.performedAt)) / 86_400_000) };
    })
    .filter((c) => o.includeOther || c.relevance !== "OTHER")
    .sort((a, b) => RANK[a.relevance] - RANK[b.relevance] || a.ageDays - b.ageDays || a.examId.localeCompare(b.examId))
    .slice(0, o.limit ?? 10);
}
