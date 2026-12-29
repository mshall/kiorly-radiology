import { DomainError } from "./errors.ts";
import type { ReferralRecord } from "./referral.ts";
import type { StudyRef } from "./pacs.ts";

/**
 * Imaging traceability (G01 S09). Pure functions: they classify and explain, they never repair, merge or release anything.
 * Every time window is a CONFIGURATION INPUT (none is built in). A mismatch always becomes a hold for authorised resolution.
 */

// ---------------------------------------------------------------------------------------------------------------- scope
export type RadiologyScope = { mode: "DEPARTMENT"; hostOrganizationId: string; departmentId: string } | { mode: "STANDALONE"; organizationId: string };
/** A hospital department is scoped to its host organisation and department; a standalone centre has neither. Mixed input is refused. */
export function resolveRadiologyScope(i: { organizationType: string; organizationId: string; departmentId?: string; hostOrganizationId?: string }): RadiologyScope {
  if (i.organizationType === "INTEGRATED_DEPARTMENT") {
    if (!i.departmentId || !i.hostOrganizationId) throw new DomainError("SCOPE_DEPARTMENT_INCOMPLETE", "a hospital department names its department and its host organisation");
    return { mode: "DEPARTMENT", hostOrganizationId: i.hostOrganizationId, departmentId: i.departmentId };
  }
  if (i.organizationType === "INDEPENDENT_ORGANIZATION") {
    if (i.departmentId || i.hostOrganizationId) throw new DomainError("SCOPE_STANDALONE_HAS_HOST", "a standalone centre has no host organisation or department");
    return { mode: "STANDALONE", organizationId: i.organizationId };
  }
  throw new DomainError("SCOPE_UNKNOWN", `unknown organisation type ${i.organizationType}`);
}
/** Data of one scope is never visible to another: a department sees only its own host and department. */
export const sameScope = (a: RadiologyScope, b: RadiologyScope): boolean =>
  a.mode === b.mode && (a.mode === "DEPARTMENT" ? b.mode === "DEPARTMENT" && a.hostOrganizationId === b.hostOrganizationId && a.departmentId === b.departmentId : b.mode === "STANDALONE" && a.organizationId === b.organizationId);

// ---------------------------------------------------------------------------------------------------------------- missing series
export interface ExpectedSeries { seriesInstanceUid: string; instanceCount: number }
export interface ArchivedSeries { seriesInstanceUid: string; instanceCount: number }
export interface SeriesTrace { status: "COMPLETE" | "MISSING_SERIES" | "SHORT_SERIES"; missing: string[]; short: { seriesInstanceUid: string; expected: number; found: number }[]; extra: string[]; hold: boolean }
/** Expected series come from the performed procedure step; found series from the archive. A gap holds the study for authorised resolution: it is never silently completed. */
export function traceSeries(expected: ExpectedSeries[], found: ArchivedSeries[]): SeriesTrace {
  const f = new Map(found.map((s) => [s.seriesInstanceUid, s.instanceCount]));
  const missing = expected.filter((e) => !f.has(e.seriesInstanceUid)).map((e) => e.seriesInstanceUid);
  const short = expected.filter((e) => f.has(e.seriesInstanceUid) && f.get(e.seriesInstanceUid)! < e.instanceCount).map((e) => ({ seriesInstanceUid: e.seriesInstanceUid, expected: e.instanceCount, found: f.get(e.seriesInstanceUid)! }));
  const extra = found.filter((s) => !expected.some((e) => e.seriesInstanceUid === s.seriesInstanceUid)).map((s) => s.seriesInstanceUid);
  const status = missing.length ? "MISSING_SERIES" : short.length ? "SHORT_SERIES" : "COMPLETE";
  return { status, missing, short, extra, hold: status !== "COMPLETE" };
}

// ---------------------------------------------------------------------------------------------------------------- remote reading
export type RemoteEventType = "ASSIGNED" | "IMAGES_SHARED" | "REPORT_RETURNED" | "SHARE_REVOKED";
export interface RemoteEvent { type: RemoteEventType; at: string; actor: string; readerOrganizationId?: string; readerId?: string }
export interface RemoteTrace { events: RemoteEvent[]; gaps: ("REPORT_WITHOUT_ASSIGNMENT" | "REPORT_WITHOUT_SHARE" | "REPORT_AFTER_REVOCATION" | "SHARED_WITHOUT_ASSIGNMENT")[]; state: "NOT_ASSIGNED" | "ASSIGNED" | "IN_READING" | "RETURNED" | "REVOKED"; hold: boolean }
/** The remote read of one exam in time order, with every gap named. A report from a reader who was not assigned, or after the share was revoked, is a hold. */
export function traceRemoteReading(events: RemoteEvent[]): RemoteTrace {
  const e = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const idx = (t: RemoteEventType) => e.findIndex((x) => x.type === t);
  const lastIdx = (t: RemoteEventType) => e.map((x) => x.type).lastIndexOf(t);
  const gaps: RemoteTrace["gaps"] = [];
  const ret = idx("REPORT_RETURNED");
  if (ret >= 0) {
    if (idx("ASSIGNED") < 0 || idx("ASSIGNED") > ret) gaps.push("REPORT_WITHOUT_ASSIGNMENT");
    if (idx("IMAGES_SHARED") < 0 || idx("IMAGES_SHARED") > ret) gaps.push("REPORT_WITHOUT_SHARE");
    if (lastIdx("SHARE_REVOKED") >= 0 && lastIdx("SHARE_REVOKED") < ret && lastIdx("SHARE_REVOKED") > lastIdx("IMAGES_SHARED")) gaps.push("REPORT_AFTER_REVOCATION");
  } else if (idx("IMAGES_SHARED") >= 0 && idx("ASSIGNED") < 0) gaps.push("SHARED_WITHOUT_ASSIGNMENT");
  const state: RemoteTrace["state"] = lastIdx("SHARE_REVOKED") > lastIdx("IMAGES_SHARED") && lastIdx("SHARE_REVOKED") >= 0 ? "REVOKED" : ret >= 0 ? "RETURNED" : idx("IMAGES_SHARED") >= 0 ? "IN_READING" : idx("ASSIGNED") >= 0 ? "ASSIGNED" : "NOT_ASSIGNED";
  return { events: e, gaps, state, hold: gaps.length > 0 };
}

// ---------------------------------------------------------------------------------------------------------------- external referral
export interface ReferralTrace { referralId: string; source: string; trust: string; issuedOrReceivedAt: string | null; manuallyConfirmedBy: string | null; claimedBy: string | null; fulfilledExamIds: string[]; state: string; presentedAsVerified: boolean; steps: { at: string; actor: string; action: string }[] }
/** Source, trust level and every step of a referral, from the record itself. An unverified external referral is never reported as verified. */
export function traceExternalReferral(r: ReferralRecord): ReferralTrace {
  return {
    referralId: r.document.referralId, source: r.document.source, trust: r.trust, state: r.status.state,
    issuedOrReceivedAt: r.audit[0]?.at ?? null, manuallyConfirmedBy: r.manualConfirmation?.by ?? null, claimedBy: r.claim?.organizationId ?? null,
    fulfilledExamIds: r.document.items.flatMap((i) => i.fulfilledByExamIds),
    presentedAsVerified: r.trust === "DIGITAL_ATTESTED",
    steps: r.audit.map((a) => ({ at: a.at, actor: a.actor, action: a.action })),
  };
}

// ---------------------------------------------------------------------------------------------------------------- late studies
export type ArrivalState = "NOT_DUE" | "LATE" | "ARRIVED" | "ARRIVED_LATE" | "CONFLICT";
/** An examination performed at `performedAt` expects its study within `windowMinutes` (the centre's own, required). Late is a worklist item, never an auto-closure. */
export function classifyStudyArrival(i: { performedAt: string; now: string; windowMinutes: number; arrivedAt?: string; found: StudyRef[] }): ArrivalState {
  if (!Number.isSafeInteger(i.windowMinutes) || i.windowMinutes < 1) throw new DomainError("ARRIVAL_WINDOW", "the arrival window is a configured whole number of minutes");
  if (new Set(i.found.map((s) => s.studyInstanceUid)).size > 1) return "CONFLICT";
  const due = Date.parse(i.performedAt) + i.windowMinutes * 60_000;
  if (i.found.length) return i.arrivedAt && Date.parse(i.arrivedAt) > due ? "ARRIVED_LATE" : "ARRIVED";
  return Date.parse(i.now) > due ? "LATE" : "NOT_DUE";
}

// ---------------------------------------------------------------------------------------------------------------- duplicate identifiers across facilities
export interface FacilityStudy { facilityId: string; accessionNumber: string; studyInstanceUid: string; patientKey: string }
export interface IdentifierConflict { kind: "ACCESSION_IN_TWO_FACILITIES" | "STUDY_UID_IN_TWO_FACILITIES"; identifier: string; facilities: string[] }
/** The same accession or study UID in two facilities is never merged: it becomes a conflict for authorised resolution, and patient keys are never compared across facilities as identity. */
export function detectCrossFacilityConflicts(rows: FacilityStudy[]): IdentifierConflict[] {
  const out: IdentifierConflict[] = [];
  const by = <K extends "accessionNumber" | "studyInstanceUid">(k: K) => { const m = new Map<string, FacilityStudy[]>(); for (const r of rows) m.set(r[k], [...(m.get(r[k]) ?? []), r]); return m; };
  for (const [acc, list] of by("accessionNumber")) {
    const facilities = [...new Set(list.map((x) => x.facilityId))];
    if (facilities.length > 1) out.push({ kind: "ACCESSION_IN_TWO_FACILITIES", identifier: acc, facilities: facilities.sort() });
  }
  for (const [uid, list] of by("studyInstanceUid")) {
    const facilities = [...new Set(list.map((x) => x.facilityId))];
    if (facilities.length > 1) out.push({ kind: "STUDY_UID_IN_TWO_FACILITIES", identifier: uid, facilities: facilities.sort() });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------- unavailable viewer
export interface ViewerProbe { reachable: boolean; reason?: "TIMEOUT" | "NOT_FOUND" | "FORBIDDEN" | "SERVER_ERROR" }
export interface ViewerDecision { viewer: "AVAILABLE" | "UNAVAILABLE"; readingBlocked: boolean; clinicalStateChanged: false; reportAccessible: boolean; nextStep: "NONE" | "RETRY_OR_USE_ALTERNATE_VIEWER"; reason?: string }
/** A viewer outage blocks image reading only. It never changes the examination or report state, never loses data, and is shown to staff with a next step. */
export function decideViewerAvailability(p: ViewerProbe): ViewerDecision {
  return p.reachable
    ? { viewer: "AVAILABLE", readingBlocked: false, clinicalStateChanged: false, reportAccessible: true, nextStep: "NONE" }
    : { viewer: "UNAVAILABLE", readingBlocked: true, clinicalStateChanged: false, reportAccessible: true, nextStep: "RETRY_OR_USE_ALTERNATE_VIEWER", reason: p.reason ?? "UNREACHABLE" };
}

// ---------------------------------------------------------------------------------------------------------------- archived retrieval
export interface RetrievalAttempt { studyId: string; tier: "HOT" | "WARM" | "ARCHIVE"; bytes: number }
export type RetrievalResult = { studyId: string; outcome: "OK" | "FAILED"; chargedBytes: number; tierAfter: "HOT" | "WARM" | "ARCHIVE"; dataLost: false; retryable: boolean };
/** Retrieval from the archive tier: success is charged once; a failure is charged nothing, loses nothing and stays retryable. */
export async function retrieveArchived(a: RetrievalAttempt, fetchStudy: () => Promise<unknown>): Promise<RetrievalResult> {
  try { await fetchStudy(); return { studyId: a.studyId, outcome: "OK", chargedBytes: a.tier === "ARCHIVE" ? a.bytes : 0, tierAfter: a.tier === "ARCHIVE" ? "HOT" : a.tier, dataLost: false, retryable: false }; }
  catch { return { studyId: a.studyId, outcome: "FAILED", chargedBytes: 0, tierAfter: a.tier, dataLost: false, retryable: true }; }
}
