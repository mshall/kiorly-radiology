import { createHash } from "node:crypto";
import { DomainError, canonicalJson } from "@kiorly/vertical-framework";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// ------------------------------------------------------------------------------------------------ clinical notes
export type NoteKind = "SOAP" | "PROGRESS" | "POST_OP" | "ADDENDUM";
export interface NoteBody { subjective?: string; objective?: string; assessment?: string; plan?: string; text?: string }
export interface ClinicalNote {
  id: string; patientRef: string; kind: NoteKind; appointmentId?: string; teeth: number[]; body: NoteBody; status: "DRAFT" | "SIGNED";
  author: string; createdAt: string; signedBy?: string; signedAt?: string; sealSha256?: string; addendumOf?: string;
}
const NOTE_FIELDS = ["subjective", "objective", "assessment", "plan", "text"] as const;
export function validateNoteBody(k: NoteKind, b: NoteBody): string[] {
  const out: string[] = []; let any = false;
  for (const f of NOTE_FIELDS) { const v = b[f]; if (v === undefined) continue; if (typeof v !== "string" || v.length > 4000) out.push(`${f}: text up to 4000 characters`); else if (v.trim()) any = true; }
  for (const k2 of Object.keys(b)) if (!(NOTE_FIELDS as readonly string[]).includes(k2)) out.push(`unknown field ${k2}`);
  if (!any) out.push("a note cannot be empty");
  if (k === "SOAP" && !(b.assessment?.trim() || b.objective?.trim())) out.push("a SOAP note needs an objective or assessment section");
  return out;
}
export function draftNote(i: { id: string; patientRef: string; kind: NoteKind; appointmentId?: string; teeth?: number[]; body: NoteBody; author: string; at: string; addendumOf?: string }): ClinicalNote {
  const issues = validateNoteBody(i.kind, i.body); if (issues.length) throw new DomainError("NOTE_INVALID", issues.join("; "));
  return { id: i.id, patientRef: i.patientRef, kind: i.kind, ...(i.appointmentId ? { appointmentId: i.appointmentId } : {}), teeth: i.teeth ?? [], body: i.body, status: "DRAFT", author: i.author, createdAt: i.at, ...(i.addendumOf ? { addendumOf: i.addendumOf } : {}) };
}
export function editNote(n: ClinicalNote, body: NoteBody, teeth: number[] | undefined, by: string): ClinicalNote {
  if (n.status === "SIGNED") throw new DomainError("SIGNED_IMMUTABLE", "a signed note is changed only by an addendum");
  if (by !== n.author) throw new DomainError("FORBIDDEN", "only the author edits a draft");
  const issues = validateNoteBody(n.kind, body); if (issues.length) throw new DomainError("NOTE_INVALID", issues.join("; "));
  return { ...n, body, teeth: teeth ?? n.teeth };
}
export function signNote(n: ClinicalNote, by: string, at: string): ClinicalNote {
  if (n.status === "SIGNED") throw new DomainError("SIGNED_IMMUTABLE", "already signed");
  const seal = sha(canonicalJson({ id: n.id, p: n.patientRef, k: n.kind, b: n.body, t: n.teeth, a: n.author, by, at, add: n.addendumOf ?? null }));
  return { ...n, status: "SIGNED", signedBy: by, signedAt: at, sealSha256: seal };
}
export function verifyNoteSeal(n: ClinicalNote): boolean {
  return n.status === "SIGNED" && !!n.sealSha256 && n.sealSha256 === sha(canonicalJson({ id: n.id, p: n.patientRef, k: n.kind, b: n.body, t: n.teeth, a: n.author, by: n.signedBy, at: n.signedAt, add: n.addendumOf ?? null }));
}

// ------------------------------------------------------------------------------------------------ consents and forms
export type ConsentKind = "GENERAL_TREATMENT" | "PROCEDURE" | "ANAESTHESIA" | "EXTRACTION_SURGERY" | "IMPLANT" | "ORTHODONTIC" | "IMAGING" | "PHOTO_USE" | "DATA_PROCESSING" | "TREATMENT_PLAN";
export const CONSENT_KINDS: readonly ConsentKind[] = ["GENERAL_TREATMENT", "PROCEDURE", "ANAESTHESIA", "EXTRACTION_SURGERY", "IMPLANT", "ORTHODONTIC", "IMAGING", "PHOTO_USE", "DATA_PROCESSING", "TREATMENT_PLAN"];
export interface ConsentTemplate {
  id: string; kind: ConsentKind; version: number; titleEn: string; titleAr: string; bodyEn: string; bodyAr: string;
  /** DRAFT templates can never be signed. APPROVED needs a named approver and a reference to the legal review. */
  status: "DRAFT" | "APPROVED" | "RETIRED"; approvedBy?: string; legalReviewRef?: string; approvedAt?: string;
}
export function digestOfTemplate(t: Pick<ConsentTemplate, "id" | "version" | "bodyEn" | "bodyAr">): string { return sha(canonicalJson({ id: t.id, v: t.version, en: t.bodyEn, ar: t.bodyAr })); }
export function approveTemplate(t: ConsentTemplate, by: string, legalReviewRef: string, at: string): ConsentTemplate {
  if (t.status !== "DRAFT") throw new DomainError("INVALID_TRANSITION", "only a draft template is approved");
  if (!legalReviewRef?.trim()) throw new DomainError("LEGAL_REVIEW_REQUIRED", "approval needs the reference of the legal review (counsel)");
  return { ...t, status: "APPROVED", approvedBy: by, legalReviewRef: legalReviewRef.trim(), approvedAt: at };
}
export interface ConsentRecord {
  id: string; patientRef: string; templateId: string; templateVersion: number; bodyDigest: string; kind: ConsentKind; locale: "en" | "ar";
  by: "PATIENT" | "GUARDIAN"; signerName: string; guardianRef?: string; method: "TYPED" | "DRAWN"; signatureDigest: string; witness?: string; at: string;
  planId?: string; itemId?: string; teeth: number[]; withdrawnAt?: string; withdrawnReason?: string;
}
export function signConsent(t: ConsentTemplate, i: { id: string; patientRef: string; patientIsMinor: boolean; by: "PATIENT" | "GUARDIAN"; signerName: string; guardianRef?: string; method: "TYPED" | "DRAWN"; signature: string; locale: "en" | "ar"; witness?: string; at: string; planId?: string; itemId?: string; teeth?: number[] }): ConsentRecord {
  if (t.status !== "APPROVED") throw new DomainError("TEMPLATE_NOT_APPROVED", "this form has not been approved by legal review and cannot be signed");
  if (!i.signerName?.trim() || !i.signature?.trim()) throw new DomainError("SIGNATURE_REQUIRED", "signer name and signature are required");
  if (i.patientIsMinor && i.by !== "GUARDIAN") throw new DomainError("GUARDIAN_REQUIRED", "a minor's consent is given by a guardian");
  if (i.by === "GUARDIAN" && !i.guardianRef) throw new DomainError("GUARDIAN_REQUIRED", "guardian reference missing");
  if (i.signature.length > 200_000) throw new DomainError("BAD_REQUEST", "signature too large");
  return { id: i.id, patientRef: i.patientRef, templateId: t.id, templateVersion: t.version, bodyDigest: digestOfTemplate(t), kind: t.kind, locale: i.locale, by: i.by, signerName: i.signerName.trim(), ...(i.guardianRef ? { guardianRef: i.guardianRef } : {}),
    method: i.method, signatureDigest: sha(i.signature), ...(i.witness ? { witness: i.witness } : {}), at: i.at, ...(i.planId ? { planId: i.planId } : {}), ...(i.itemId ? { itemId: i.itemId } : {}), teeth: i.teeth ?? [] };
}
export function withdrawConsent(c: ConsentRecord, reason: string, at: string): ConsentRecord {
  if (c.withdrawnAt) throw new DomainError("INVALID_TRANSITION", "already withdrawn");
  if (!reason?.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
  return { ...c, withdrawnAt: at, withdrawnReason: reason.trim() };
}
/** A consent supports a plan or item only while it exists, belongs to the patient, is not withdrawn, and (when scoped) names that plan. */
export function consentSupports(c: ConsentRecord | undefined, patientRef: string, scope: { planId?: string; itemId?: string } = {}): { ok: boolean; reason?: string } {
  if (!c) return { ok: false, reason: "CONSENT_NOT_FOUND" };
  if (c.patientRef !== patientRef) return { ok: false, reason: "CONSENT_OTHER_PATIENT" };
  if (c.withdrawnAt) return { ok: false, reason: "CONSENT_WITHDRAWN" };
  if (scope.planId && c.planId && c.planId !== scope.planId) return { ok: false, reason: "CONSENT_OTHER_PLAN" };
  if (scope.itemId && c.itemId && c.itemId !== scope.itemId) return { ok: false, reason: "CONSENT_OTHER_ITEM" };
  return { ok: true };
}
/** Starter wording so a new organisation has something to review. Every starter is DRAFT: counsel must replace or approve it before use. */
export const STARTER_CONSENT_TEMPLATES: readonly Pick<ConsentTemplate, "kind" | "titleEn" | "titleAr" | "bodyEn" | "bodyAr">[] = CONSENT_KINDS.map((kind) => ({
  kind, titleEn: `${kind.replace(/_/g, " ").toLowerCase()} (starter, not approved)`, titleAr: "نموذج مبدئي غير معتمد",
  bodyEn: "STARTER TEXT, NOT LEGAL ADVICE. Replace with wording approved by your legal counsel before use. Describe the procedure, its purpose, material risks, alternatives, expected recovery, costs and the patient's right to ask questions and withdraw consent.",
  bodyAr: "نص مبدئي وليس استشارة قانونية. استبدله بصياغة يعتمدها مستشارك القانوني قبل الاستخدام. اشرح الإجراء وغرضه والمخاطر الجوهرية والبدائل ومدة التعافي والتكلفة وحق المريض في السؤال وسحب الموافقة.",
}));

// ------------------------------------------------------------------------------------------------ prescriptions (record + print; not an electronic prescription)
export interface RxItem {
  drug: string; strength?: string; form?: string; dose: string; route: "ORAL" | "TOPICAL" | "RINSE" | "OTHER"; frequency: string; durationDays: number; instructions?: string;
  /** Catalogue or prescriber flag (additive). True blocks the item: controlled medicines are never issued (E16, @kiorex/erx-core). */
  controlled?: boolean;
  /** Catalogue schedule or class text (additive); anything other than "not scheduled" blocks the item. */
  schedule?: string;
}
export interface RxSafetyOptions {
  /** Organisation or market list of controlled ingredient names (DentalConfig.controlledIngredients). Empty means only flag and schedule are checked. */
  controlledIngredients?: readonly string[];
  /**
   * Port to the shared controlled-medicine rule (layer 3, @kiorex/erx-core isControlled; the API injects it). Without it the domain is conservative:
   * any item flagged controlled or carrying any schedule text is blocked.
   */
  isControlled?: (i: { controlled?: boolean | null; schedule?: string | null }) => boolean;
}
export const CONTROLLED_NOT_PERMITTED = "CONTROLLED_NOT_PERMITTED" as const;
const conservativeRule = (i: { controlled?: boolean | null; schedule?: string | null }) => i.controlled === true || (typeof i.schedule === "string" && i.schedule.trim() !== "");
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * E16 safety P0: items that must stop a prescription. The flag and schedule rule is the shared one (@kiorex/erx-core, injected as a port); the ingredient list
 * matches the free-text drug name case-insensitively from a word start (so a brand that contains the ingredient is caught). An unknown drug is never an override.
 */
export function rxControlledBlockers(items: readonly RxItem[], controlledIngredients: readonly string[] = [], isControlled: RxSafetyOptions["isControlled"] = conservativeRule): RxItem[] {
  const words = controlledIngredients.map((w) => w.trim()).filter(Boolean).map((w) => new RegExp(`(^|[^\\p{L}])${escapeRe(w)}`, "iu"));
  return items.filter((i) => isControlled({ controlled: i.controlled ?? null, schedule: i.schedule ?? null }) || words.some((re) => re.test(i.drug ?? "")));
}
function assertNoControlledRx(items: readonly RxItem[], o?: RxSafetyOptions): void {
  const hit = rxControlledBlockers(items, o?.controlledIngredients ?? [], o?.isControlled);
  if (hit.length) throw new DomainError(CONTROLLED_NOT_PERMITTED, `controlled medicines cannot be prescribed through Kiorly Dental (${hit.length} item${hit.length > 1 ? "s" : ""}); use the paper process that applies to you`);
}
export interface Prescription {
  id: string; patientRef: string; prescriberId: string; items: RxItem[]; indication: string; allergiesChecked: boolean; status: "DRAFT" | "ISSUED" | "CANCELLED";
  createdAt: string; issuedAt?: string; cancelledAt?: string; cancelReason?: string; erxDraftRef?: string;
}
/** Printed on every dental prescription record. It never says the record is an electronic or legally valid prescription. */
export const RX_NOTICE = { en: "Kiorly Dental prescription record. This is not an electronic prescription and has no legal validity by itself. A valid prescription is one issued and signed by the prescriber under the rules that apply to them (for example through Kiorly Clinic eRx).", ar: "سجل وصفة في كيورلي لطب الأسنان. هذه ليست وصفة إلكترونية وليس لها قيمة قانونية بذاتها. الوصفة الصحيحة هي التي يصدرها الطبيب ويوقعها وفق القواعد التي تنطبق عليه (مثلا عبر الوصفة الإلكترونية في كيورلي كلينك)." } as const;
export function validateRx(items: RxItem[], indication: string): string[] {
  const out: string[] = [];
  if (!items.length) out.push("at least one medicine");
  if (items.length > 10) out.push("at most 10 medicines");
  items.forEach((m, n) => {
    const p = `item ${n + 1}`;
    if (!m.drug?.trim() || m.drug.length > 120) out.push(`${p}: medicine name`);
    if (!m.dose?.trim() || m.dose.length > 80) out.push(`${p}: dose`);
    if (!m.frequency?.trim() || m.frequency.length > 80) out.push(`${p}: frequency`);
    if (!["ORAL", "TOPICAL", "RINSE", "OTHER"].includes(m.route)) out.push(`${p}: route`);
    if (!Number.isInteger(m.durationDays) || m.durationDays < 1 || m.durationDays > 90) out.push(`${p}: duration 1 to 90 days`);
  });
  if (!indication?.trim()) out.push("indication");
  return out;
}
export function draftRx(i: { id: string; patientRef: string; prescriberId: string; items: RxItem[]; indication: string; at: string }, o?: RxSafetyOptions): Prescription {
  const issues = validateRx(i.items, i.indication); if (issues.length) throw new DomainError("RX_INVALID", issues.join("; "));
  assertNoControlledRx(i.items, o);
  return { id: i.id, patientRef: i.patientRef, prescriberId: i.prescriberId, items: i.items, indication: i.indication.trim(), allergiesChecked: false, status: "DRAFT", createdAt: i.at };
}
/** Issuing needs the prescriber to confirm the allergy check. The engine does not check interactions: that remains the prescriber's duty. */
export function issueRx(r: Prescription, allergiesChecked: boolean, at: string, o?: RxSafetyOptions): Prescription {
  if (r.status !== "DRAFT") throw new DomainError("INVALID_TRANSITION", `a ${r.status.toLowerCase()} prescription cannot be issued`);
  assertNoControlledRx(r.items, o); // re-checked at issue: the list may have grown since the draft
  if (!allergiesChecked) throw new DomainError("ALLERGY_CHECK_REQUIRED", "confirm the allergy check before issuing");
  return { ...r, allergiesChecked: true, status: "ISSUED", issuedAt: at };
}
export function cancelRx(r: Prescription, reason: string, at: string): Prescription {
  if (r.status === "CANCELLED") throw new DomainError("INVALID_TRANSITION", "already cancelled");
  if (!reason?.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
  return { ...r, status: "CANCELLED", cancelledAt: at, cancelReason: reason.trim() };
}
