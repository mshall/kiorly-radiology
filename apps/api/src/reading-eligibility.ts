import { workforcePlan, credentialExpiry } from "@kiorex/engines";
import type { ModalityId } from "@kiorly/radiology-domain";
import { DEFAULT_RIGHT_RULES } from "./credentials.ts";

/**
 * V5.1: who may be PROPOSED to read an exam, using the shared workforcePlan engine and the credential register (no second eligibility rule here).
 * The engine excludes anyone without the modality qualification, without every required credential currently VERIFIED on the day (a lapsed or unverified
 * licence or syndicate registration excludes), on leave, outside their hours, or over their weekly hours. Queue length only orders the people who passed.
 * A proposal for a person to accept: nothing is assigned here, and with nobody eligible the exam stays unassigned (escalate, never fill with an unqualified reader).
 * No route and no flag use this yet; it is a library function for the radiologist queue.
 */
export type RegisterReader = {
  staffRef: string;
  /** Modalities this reader is qualified to read. */
  modalities: readonly ModalityId[];
  /** Rows of the credential register for this person. */
  credentials: readonly credentialExpiry.Credential[];
  openReads: number;
  /** Minutes of the exam day they are on duty, as [from, to] pairs; none means not on duty. */
  onDuty: ReadonlyArray<{ fromMin: number; toMin: number }>;
  onLeave?: boolean;
  maxWeeklyMinutes: number;
  assignedMinutesThisWeek?: number;
};

/** Credential kinds the report-signing right needs. Fails closed if the register rule ever offers alternatives, because the engine needs each kind by name. */
export function signingKinds(): string[] {
  return DEFAULT_RIGHT_RULES["report-signing"].requires.map((r) => {
    if (r.anyOf.length !== 1) throw new Error("report-signing rule offers alternatives: map it explicitly before using the workforce engine");
    return r.anyOf[0] as string;
  });
}

export function proposeFromRegister(o: { examId: string; orgRef: string; modality: ModalityId; day: string; startMin: number; endMin: number }, readers: readonly RegisterReader[]) {
  const task: workforcePlan.Task = { id: o.examId, orgRef: o.orgRef, day: o.day, startMin: o.startMin, endMin: o.endMin, requiredQualification: `READS_${o.modality}`, requiredCredentialKinds: signingKinds() };
  const staff: workforcePlan.StaffMember[] = readers.map((r) => ({
    id: r.staffRef, orgRef: r.credentials[0]?.orgRef ?? o.orgRef, qualifications: r.modalities.map((m) => `READS_${m}`), credentials: r.credentials,
    maxWeeklyMinutes: r.maxWeeklyMinutes, availability: r.onDuty.map((d) => ({ day: o.day, ...d })), ...(r.onLeave ? { leaveDays: [o.day] } : {}), ...(r.assignedMinutesThisWeek != null ? { assignedMinutesThisWeek: r.assignedMinutesThisWeek } : {}),
  }));
  const res = workforcePlan.candidates(task, staff);
  const open = new Map(readers.map((r) => [r.staffRef, r.openReads]));
  const eligible = res.candidates.map((c) => ({ readerId: c.staffId, openReads: open.get(c.staffId) ?? 0 }))
    .sort((a, b) => a.openReads - b.openReads || a.readerId.localeCompare(b.readerId));
  return {
    examId: o.examId, eligible, excluded: res.excluded.map((e) => ({ readerId: e.staffId, reason: e.reason })), proposedReaderId: eligible[0]?.readerId ?? null,
    requiresAcceptance: true as const, escalate: eligible.length === 0,
  };
}
