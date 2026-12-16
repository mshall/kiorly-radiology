import { DomainError } from "./errors.ts";
import { applyEvent, newTracked } from "./state-machine.ts";
import type { Tracked } from "./state-machine.ts";
import { reportMachine } from "./machines.ts";
import type { ReportState } from "./machines.ts";
import { canonicalJson, sha256 } from "./referral.ts";

/** The language the report text is written in (a label of the source; the text itself is never translated or rewritten). */
export type ReportLanguage = "en" | "ar" | "fr" | "es";
export const REPORT_LANGUAGES = ["en", "ar", "fr", "es"] as const;
export interface ReportContent { language: ReportLanguage; technique: string; findings: string; impression: string; /** R02 coded assessment, sealed with the text. */ structured?: import("./structured.ts").StructuredAssessment; /** R08 key images with labels and annotations, sealed with the text. */ keyImages?: import("./key-images.ts").KeyImage[] }
export type ReportKind = "ORIGINAL" | "ADDENDUM" | "AMENDMENT";
export interface Signer { userId: string; role: "RADIOLOGIST" | "RADIOGRAPHER" | "SYSTEM" | "AI"; credentialStatus: "VERIFIED" | "UNVERIFIED" | "EXPIRED" | "SUSPENDED"; licenceExpiresAt: string | null; automated: boolean }

export interface ReportVersion {
  reportId: string;
  versionNo: number;
  kind: ReportKind;
  supersedesVersionNo: number | null;
  reason: string | null;
  content: ReportContent;
  /** Autosave trail of draft hashes; not clinical content. */
  draftSaves: number;
  aiAssisted: boolean;
  /** Required before signing when aiAssisted: a human read and accepted every AI-suggested part. */
  aiHumanReviewed: boolean;
  state: Tracked<ReportState>;
  seal: { contentHash: string; signedBy: string; signedAt: string } | null;
}

const key = (r: ReportVersion, ev: string) => `${r.reportId}:v${r.versionNo}:${ev}`;
const empty = (c: ReportContent) => !c.findings.trim() || !c.impression.trim();

export function createReport(reportId: string, assigneeId: string, now: string): ReportVersion {
  let st = newTracked(reportMachine, `${reportId}:v1`);
  st = applyEvent(reportMachine, st, "assign", { key: `${reportId}:v1:assign`, actor: assigneeId, at: now }).entity;
  st = applyEvent(reportMachine, st, "start_draft", { key: `${reportId}:v1:start`, actor: assigneeId, at: now }).entity;
  return { reportId, versionNo: 1, kind: "ORIGINAL", supersedesVersionNo: null, reason: null, content: { language: "en", technique: "", findings: "", impression: "" }, draftSaves: 0, aiAssisted: false, aiHumanReviewed: false, state: st, seal: null };
}

/** Editing is possible only while DRAFT. A sealed version can never be edited: there is no code path. */
export function saveDraft(r: ReportVersion, content: ReportContent, opts: { aiAssisted?: boolean } = {}): ReportVersion {
  if (r.state.state !== "DRAFT") throw new DomainError("SIGNED_IMMUTABLE", `report version is ${r.state.state}; create an amendment or addendum`);
  return { ...r, content: { ...content }, draftSaves: r.draftSaves + 1, aiAssisted: r.aiAssisted || !!opts.aiAssisted, aiHumanReviewed: false };
}
export function confirmAiReviewed(r: ReportVersion): ReportVersion {
  if (r.state.state !== "DRAFT" && r.state.state !== "IN_REVIEW") throw new DomainError("NOT_EDITABLE", "only open drafts");
  return { ...r, aiHumanReviewed: true };
}
export function submitForReview(r: ReportVersion, actor: string, now: string): ReportVersion {
  return { ...r, state: applyEvent(reportMachine, r.state, "submit_review", { key: `${key(r, "review")}:${r.state.version}`, actor, at: now }).entity };
}

/** Sign: only a credential-verified, unexpired human radiologist. Automated or AI signers are refused. */
export function signReport(r: ReportVersion, s: Signer, now: string, opts: { peerReviewRequired?: boolean } = {}): ReportVersion {
  if (r.state.state === "SIGNED" && r.seal?.signedBy === s.userId) return r; // idempotent
  if (s.automated || s.role === "SYSTEM" || s.role === "AI") throw new DomainError("AUTOMATED_SIGNING_FORBIDDEN", "reports are signed only by a human radiologist");
  if (s.role !== "RADIOLOGIST") throw new DomainError("SIGNER_ROLE", "only a radiologist signs a report");
  if (s.credentialStatus !== "VERIFIED") throw new DomainError("CREDENTIAL_NOT_VERIFIED", `credential is ${s.credentialStatus}`);
  if (s.licenceExpiresAt && Date.parse(s.licenceExpiresAt) <= Date.parse(now)) throw new DomainError("LICENCE_EXPIRED", "licence expired");
  if (empty(r.content)) throw new DomainError("EMPTY_REPORT", "findings and impression are required");
  if (r.aiAssisted && !r.aiHumanReviewed) throw new DomainError("AI_REVIEW_REQUIRED", "AI-assisted content must be reviewed by the signer first");
  if (opts.peerReviewRequired && r.state.state !== "IN_REVIEW") throw new DomainError("PEER_REVIEW_REQUIRED", "this organisation requires peer review before signing");
  const state = applyEvent(reportMachine, r.state, "sign", { key: key(r, "sign"), actor: s.userId, at: now }).entity;
  const contentHash = sha256(canonicalJson({ id: r.reportId, v: r.versionNo, kind: r.kind, sup: r.supersedesVersionNo, c: r.content }));
  return { ...r, state, seal: { contentHash, signedBy: s.userId, signedAt: now } };
}

export function verifySeal(r: ReportVersion): boolean {
  return !!r.seal && r.seal.contentHash === sha256(canonicalJson({ id: r.reportId, v: r.versionNo, kind: r.kind, sup: r.supersedesVersionNo, c: r.content }));
}

export function releaseReport(r: ReportVersion, actor: string, now: string): ReportVersion {
  if (!verifySeal(r)) throw new DomainError("SEAL_BROKEN", "report content does not match its signature seal");
  return { ...r, state: applyEvent(reportMachine, r.state, "release", { key: key(r, "release"), actor, at: now }).entity };
}

/** Post-signature change: a NEW version (AMENDMENT replaces the original in clinical use; ADDENDUM adds to it). The original is preserved. */
export function startRevision(r: ReportVersion, kind: "AMENDMENT" | "ADDENDUM", reason: string, author: string, now: string): { original: ReportVersion; next: ReportVersion } {
  if (!["SIGNED", "RELEASED"].includes(r.state.state)) throw new DomainError("NOT_SIGNED", "only a signed or released version is revised");
  if (!reason.trim()) throw new DomainError("REASON_REQUIRED", "a revision needs a reason");
  const n = r.versionNo + 1;
  let st = newTracked(reportMachine, `${r.reportId}:v${n}`);
  st = applyEvent(reportMachine, st, "assign", { key: `${r.reportId}:v${n}:assign`, actor: author, at: now }).entity;
  st = applyEvent(reportMachine, st, "start_draft", { key: `${r.reportId}:v${n}:start`, actor: author, at: now }).entity;
  return { original: r, next: { ...r, versionNo: n, kind, supersedesVersionNo: r.versionNo, reason, draftSaves: 0, aiAssisted: false, aiHumanReviewed: false, state: st, seal: null, content: { ...r.content } } };
}

/** When an AMENDMENT is signed, the version it replaces is marked SUPERSEDED (kept, never deleted). Addenda leave the original in force. */
export function applySignedRevision(original: ReportVersion, signed: ReportVersion, actor: string, now: string): ReportVersion {
  if (signed.kind !== "AMENDMENT" || signed.state.state !== "SIGNED" || signed.supersedesVersionNo !== original.versionNo) return original;
  return { ...original, state: applyEvent(reportMachine, original.state, "supersede", { key: key(original, "supersede"), actor, at: now }).entity };
}

// ---- Critical findings ----
export type Channel = "PUSH" | "SMS" | "PHONE_CALL" | "IN_PERSON" | "EMAIL";
export interface EscalationStep { level: number; recipientUserId: string; ackWithinMinutes: number }
export interface CriticalFinding {
  id: string; reportId: string; description: string; raisedBy: string; raisedAt: string;
  responsibleClinicianId: string; channels: Channel[]; chain: EscalationStep[];
  acknowledgedBy: string | null; acknowledgedAt: string | null; escalatedToLevel: number;
}
const NON_PUSH: Channel[] = ["SMS", "PHONE_CALL", "IN_PERSON"];

export function raiseCriticalFinding(i: Omit<CriticalFinding, "acknowledgedBy" | "acknowledgedAt" | "escalatedToLevel">): CriticalFinding {
  if (!i.responsibleClinicianId) throw new DomainError("RESPONSIBLE_CLINICIAN_REQUIRED", "identify the responsible clinician");
  if (i.chain.length === 0) throw new DomainError("ESCALATION_CHAIN_REQUIRED", "an escalation chain is required");
  if (!i.channels.some((c) => NON_PUSH.includes(c))) throw new DomainError("FALLBACK_CHANNEL_REQUIRED", "ordinary push is not enough: add SMS, a phone call or in-person");
  return { ...i, acknowledgedBy: null, acknowledgedAt: null, escalatedToLevel: 0 };
}
export function acknowledgeCritical(f: CriticalFinding, userId: string, now: string): CriticalFinding {
  if (f.acknowledgedAt) return f;
  const allowed = userId === f.responsibleClinicianId || f.chain.some((s) => s.recipientUserId === userId);
  if (!allowed) throw new DomainError("NOT_AUTHORISED_TO_ACKNOWLEDGE", "only the responsible clinician or an escalation recipient acknowledges");
  return { ...f, acknowledgedBy: userId, acknowledgedAt: now };
}
/** Next action when nobody has acknowledged. Past the last level a manual phone fallback is required (never silent). */
export function escalationDue(f: CriticalFinding, now: string): { action: "NONE" | "ESCALATE" | "MANUAL_FALLBACK_REQUIRED"; toLevel?: number; recipientUserId?: string } {
  if (f.acknowledgedAt) return { action: "NONE" };
  let deadline = Date.parse(f.raisedAt);
  for (let i = 0; i < f.chain.length; i++) {
    deadline += (f.chain[i] as EscalationStep).ackWithinMinutes * 60000;
    if (Date.parse(now) < deadline) return i > f.escalatedToLevel ? { action: "ESCALATE", toLevel: i, recipientUserId: (f.chain[i] as EscalationStep).recipientUserId } : { action: "NONE" };
  }
  return { action: "MANUAL_FALLBACK_REQUIRED" };
}
