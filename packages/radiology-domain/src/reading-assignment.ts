import type { ModalityId } from "./modalities.ts";

/**
 * V5 Part 7: who may be proposed to read an exam. Pure, no clock and no database.
 * Eligibility is a hard constraint and is checked first: a radiologist who may not sign, is not qualified for the modality, or is not available is never proposed,
 * however light their queue is. Only among the eligible does workload decide, and the result is a proposal for a person to accept, never an assignment.
 */
export type ReadingExam = { examId: string; modality: ModalityId; priority: "ROUTINE" | "URGENT" | "STAT"; requiredSpecialty?: string };
export type Reader = {
  readerId: string;
  /** From the credential register: the report-signing right is held on this date (verified, not expired, not suspended). */
  canSign: boolean;
  modalities: ModalityId[];
  specialties: string[];
  available: boolean;
  /** Exams assigned and not yet signed. */
  openReads: number;
};
export type ExcludedReason = "CANNOT_SIGN" | "NOT_QUALIFIED_FOR_MODALITY" | "MISSING_SPECIALTY" | "UNAVAILABLE";
export type ReadingProposal = {
  examId: string;
  eligible: { readerId: string; openReads: number }[];
  excluded: { readerId: string; reason: ExcludedReason }[];
  proposedReaderId: string | null;
  requiresAcceptance: true;
  note: string;
};

export function proposeReaders(exam: ReadingExam, readers: Reader[]): ReadingProposal {
  const excluded: ReadingProposal["excluded"] = [];
  const eligible: ReadingProposal["eligible"] = [];
  for (const r of readers) {
    const reason: ExcludedReason | null = !r.canSign ? "CANNOT_SIGN" : !r.modalities.includes(exam.modality) ? "NOT_QUALIFIED_FOR_MODALITY"
      : exam.requiredSpecialty && !r.specialties.includes(exam.requiredSpecialty) ? "MISSING_SPECIALTY" : !r.available ? "UNAVAILABLE" : null;
    if (reason) excluded.push({ readerId: r.readerId, reason }); else eligible.push({ readerId: r.readerId, openReads: r.openReads });
  }
  // lightest queue first; the id breaks a tie so the same input always gives the same answer
  eligible.sort((a, b) => a.openReads - b.openReads || a.readerId.localeCompare(b.readerId));
  return {
    examId: exam.examId, eligible, excluded, proposedReaderId: eligible[0]?.readerId ?? null, requiresAcceptance: true,
    note: eligible.length === 0
      ? "No eligible reader. The exam stays unassigned and is not routed to anyone who is not qualified; a person must decide."
      : "A proposal only. A person accepts it; workload never overrides qualification.",
  };
}
