/**
 * S03 digital intake, KVF `forms` (KVF 1.4, merge M5): medical-history, consent and questionnaire forms filled at home, on a clinic tablet or by staff,
 * signed and versioned (contracts 1.56.0 types form-template and form-submission, event FormSubmitted). The engine is Dental's consent-form engine
 * generalised: wording is authored by the provider only, a template that collects a signature can be published only with a named approver and the
 * reference of the legal review (counsel wording stays a human gate), a DRAFT or RETIRED template can never be submitted, a minor's form is signed by
 * a guardian, and the answers are kept with a SHA-256 digest so staff see exactly what changed since the last submission. Answers never leave in events.
 */
import { createHash } from "node:crypto";
import { canonicalJson } from "./charting.ts";
import { DomainError } from "./errors.ts";
import type { Localised } from "./manifest.ts";
import type { VerticalProduct } from "./vertical-features.ts";

const bad = (m: string) => new DomainError("INVALID_INPUT", m);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export type FormKind = "INTAKE" | "CONSENT" | "QUESTIONNAIRE" | "MEDICAL_HISTORY";
export const FORM_KINDS: readonly FormKind[] = ["INTAKE", "CONSENT", "QUESTIONNAIRE", "MEDICAL_HISTORY"];
export type FieldKind = "TEXT" | "LONG_TEXT" | "NUMBER" | "DATE" | "YES_NO" | "SINGLE_CHOICE" | "MULTI_CHOICE" | "SIGNATURE" | "SECTION";
export const FIELD_KINDS: readonly FieldKind[] = ["TEXT", "LONG_TEXT", "NUMBER", "DATE", "YES_NO", "SINGLE_CHOICE", "MULTI_CHOICE", "SIGNATURE", "SECTION"];
export interface FormField { id: string; kind: FieldKind; label: Localised; required?: boolean; options?: { value: string; en: string; ar: string }[] }
export interface FormTemplate {
  templateRef: string; version: number; product: VerticalProduct; orgRef: string; kind: FormKind; title: Localised; fields: FormField[];
  requiresSignature?: boolean; status: "DRAFT" | "PUBLISHED" | "RETIRED"; authoredBy: "PROVIDER";
  /** KVF 1.10: the full wording the patient reads (e.g. a long consent text), in English and Arabic; part of the digest the signature attests to. */
  body?: Localised;
  /** KVF 1.10: whether publishing needs a legal-review reference. Default: yes for any form that is signed (as before). A consent form always needs it. */
  requiresLegalReview?: boolean;
  /** KVF approval record (not in the published template contract): who approved the wording and the legal review it rests on. */
  approvedBy?: string; legalReviewRef?: string; publishedAt?: string;
}
const ID = /^[a-z0-9_]{1,40}$/;
/** Shape checks matching contracts form-template (ids, bilingual labels, option lists). */
export function checkTemplate(t: FormTemplate): void {
  if (!t.templateRef || !t.orgRef) throw bad("templateRef and orgRef are required");
  if (!Number.isInteger(t.version) || t.version < 1) throw bad("version starts at 1");
  if (!t.title?.en?.trim() || !t.title?.ar?.trim()) throw bad("the title needs English and Arabic");
  if (!Array.isArray(t.fields) || !t.fields.length || t.fields.length > 200) throw bad("a form has 1 to 200 fields");
  const seen = new Set<string>();
  for (const f of t.fields) {
    if (!ID.test(f.id)) throw bad(`field id ${f.id} must be lower-case letters, digits or _ (40 at most)`);
    if (seen.has(f.id)) throw bad(`field ${f.id} appears twice`); seen.add(f.id);
    if (!f.label?.en?.trim() || !f.label?.ar?.trim() || f.label.en.length > 500 || f.label.ar.length > 500) throw bad(`field ${f.id} needs an English and an Arabic label (500 characters at most)`);
    const choice = f.kind === "SINGLE_CHOICE" || f.kind === "MULTI_CHOICE";
    if (choice && (!f.options?.length || f.options.length > 50)) throw bad(`field ${f.id} needs 1 to 50 options`);
    if (!choice && f.options?.length) throw bad(`field ${f.id} is not a choice and takes no options`);
    if (choice && new Set(f.options!.map((o) => o.value)).size !== f.options!.length) throw bad(`field ${f.id} has a repeated option value`);
  }
  if (t.kind === "CONSENT" && !t.requiresSignature) throw bad("a consent form collects a signature");
  if (t.body !== undefined && (!t.body?.en?.trim() || !t.body?.ar?.trim() || t.body.en.length > 20_000 || t.body.ar.length > 20_000)) throw bad("the wording needs English and Arabic (20000 characters at most each)");
  if (t.requiresLegalReview !== undefined && typeof t.requiresLegalReview !== "boolean") throw bad("requiresLegalReview is true or false");
  if (t.kind === "CONSENT" && t.requiresLegalReview === false) throw bad("a consent form always needs the legal review of its wording");
}
/** Whether publishing this template needs a legal-review reference: as configured, else any signed form; a consent form always. */
export const needsLegalReview = (t: FormTemplate): boolean => t.kind === "CONSENT" || (t.requiresLegalReview ?? !!t.requiresSignature);

/** Publishing makes a version fillable. A form that collects a signature needs the approver and the legal-review reference (human gate). */
export function publishTemplate(t: FormTemplate, i: { by: string; at: string; legalReviewRef?: string }): FormTemplate {
  if (t.status !== "DRAFT") throw new DomainError("INVALID_TRANSITION", "only a draft is published");
  checkTemplate(t);
  if (needsLegalReview(t) && !i.legalReviewRef?.trim()) throw new DomainError("LEGAL_REVIEW_REQUIRED", "this form needs the reference of the legal review of its wording");
  if (!i.by) throw bad("the approver is required");
  return { ...t, status: "PUBLISHED", approvedBy: i.by, publishedAt: i.at, ...(i.legalReviewRef?.trim() ? { legalReviewRef: i.legalReviewRef.trim() } : {}) };
}
export function retireTemplate(t: FormTemplate): FormTemplate { if (t.status !== "PUBLISHED") throw new DomainError("INVALID_TRANSITION", "only a published form is retired"); return { ...t, status: "RETIRED" }; }
/** Changing wording or fields is a new DRAFT version; the published version stays as it was (submissions keep pointing at it). */
export function nextVersion(t: FormTemplate, change: Partial<Pick<FormTemplate, "title" | "fields" | "requiresSignature" | "body" | "requiresLegalReview">>): FormTemplate {
  const { approvedBy: _a, legalReviewRef: _l, publishedAt: _p, ...rest } = t; void _a; void _l; void _p;
  return { ...rest, ...change, version: t.version + 1, status: "DRAFT" };
}
/** The wording digest a signature attests to (template ref, version, title, fields and, since KVF 1.10, the full wording when the template has one).
 *  A template without a body keeps exactly its earlier digest. */
export const templateDigest = (t: FormTemplate): string => sha(canonicalJson({ r: t.templateRef, v: t.version, t: t.title, f: t.fields, ...(t.body ? { b: t.body } : {}) }));

export type Answer = string | number | boolean | string[] | null;
export type Answers = Record<string, Answer>;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Answers checked against the template: known fields only, types per field kind, required fields present, choices from the options. */
export function checkAnswers(t: FormTemplate, a: Answers): Answers {
  if (!a || typeof a !== "object" || Array.isArray(a)) throw bad("answers must be an object");
  const byId = new Map(t.fields.map((f) => [f.id, f]));
  for (const k of Object.keys(a)) if (!byId.has(k)) throw bad(`unknown field ${k}`);
  const out: Answers = {};
  for (const f of t.fields) {
    if (f.kind === "SECTION" || f.kind === "SIGNATURE") continue;
    const v = a[f.id];
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) { if (f.required) throw new DomainError("ANSWER_REQUIRED", `${f.label.en} is required`); continue; }
    const vals = new Set((f.options ?? []).map((o) => o.value));
    const ok = f.kind === "TEXT" ? typeof v === "string" && v.length <= 500 : f.kind === "LONG_TEXT" ? typeof v === "string" && v.length <= 5000 : f.kind === "NUMBER" ? typeof v === "number" && Number.isFinite(v)
      : f.kind === "DATE" ? typeof v === "string" && DATE.test(v) && Number.isFinite(Date.parse(v)) : f.kind === "YES_NO" ? typeof v === "boolean"
      : f.kind === "SINGLE_CHOICE" ? typeof v === "string" && vals.has(v) : Array.isArray(v) && v.length <= 50 && v.every((x) => typeof x === "string" && vals.has(x)) && new Set(v).size === v.length;
    if (!ok) throw bad(`the answer to ${f.label.en} does not fit the field`);
    out[f.id] = Array.isArray(v) ? [...v].sort() : v;
  }
  return out;
}
export const answersDigest = (a: Answers): string => sha(canonicalJson(a));

export type FormChannel = "PATIENT_APP" | "KIOSK" | "STAFF";
export const FORM_CHANNELS: readonly FormChannel[] = ["PATIENT_APP", "KIOSK", "STAFF"];
export interface FormSubmission {
  submissionId: string; templateRef: string; templateVersion: number; orgRef: string; patientRef: string; channel: FormChannel; answers: Answers;
  answersSha256: string; submittedAt: string; signature?: { signedAt: string; sha256: string; by: "PATIENT" | "GUARDIAN"; signerName: string; guardianRef?: string; templateSha256: string };
  /** The submission this one replaces for the same patient and form (versioned history). */ supersedes?: string;
}
/**
 * Submits a filled form. Only a PUBLISHED template is fillable. A signed form needs the signer's name and signature; a minor's is signed by a guardian.
 * The signature is kept as a digest bound to the wording digest, never as the drawing.
 */
export function submitForm(t: FormTemplate, i: { submissionId: string; patientRef: string; channel: FormChannel; answers: Answers; at: string; patientIsMinor?: boolean; previous?: FormSubmission;
  signature?: { by: "PATIENT" | "GUARDIAN"; signerName: string; guardianRef?: string; data: string } }): FormSubmission {
  if (t.status !== "PUBLISHED") throw new DomainError("TEMPLATE_NOT_PUBLISHED", "this form is not published and cannot be filled in");
  if (!i.patientRef) throw bad("patientRef is required");
  const answers = checkAnswers(t, i.answers);
  let signature: FormSubmission["signature"];
  if (t.requiresSignature) {
    const s = i.signature;
    if (!s?.signerName?.trim() || !s.data?.trim()) throw new DomainError("SIGNATURE_REQUIRED", "the signer's name and signature are required");
    if (i.patientIsMinor && s.by !== "GUARDIAN") throw new DomainError("GUARDIAN_REQUIRED", "a minor's form is signed by a guardian");
    if (s.by === "GUARDIAN" && !s.guardianRef) throw new DomainError("GUARDIAN_REQUIRED", "the guardian reference is missing");
    if (s.data.length > 200_000) throw bad("the signature is too large");
    signature = { signedAt: i.at, sha256: sha(s.data), by: s.by, signerName: s.signerName.trim(), ...(s.guardianRef ? { guardianRef: s.guardianRef } : {}), templateSha256: templateDigest(t) };
  }
  if (i.previous && (i.previous.patientRef !== i.patientRef || i.previous.templateRef !== t.templateRef)) throw bad("the previous submission is for another patient or form");
  return { submissionId: i.submissionId, templateRef: t.templateRef, templateVersion: t.version, orgRef: t.orgRef, patientRef: i.patientRef, channel: i.channel, answers, answersSha256: answersDigest(answers), submittedAt: i.at,
    ...(signature ? { signature } : {}), ...(i.previous ? { supersedes: i.previous.submissionId } : {}) };
}
/** What changed since the previous submission (for the staff review: highlighted fields). */
export function diffAnswers(prev: Answers | undefined, next: Answers): { field: string; before: Answer | undefined; after: Answer | undefined }[] {
  const keys = [...new Set([...Object.keys(prev ?? {}), ...Object.keys(next)])].sort();
  return keys.filter((k) => canonicalJson(prev?.[k] ?? null) !== canonicalJson(next[k] ?? null)).map((k) => ({ field: k, before: prev?.[k], after: next[k] }));
}
/** FormSubmitted payload (contracts 1.56.0): ids, version, kind, channel, opaque patient key and the answers digest; never the answers. */
export function formSubmittedData(t: FormTemplate, s: FormSubmission): Record<string, unknown> {
  return { submissionId: s.submissionId, product: t.product, orgRef: s.orgRef, templateRef: s.templateRef, templateVersion: s.templateVersion, kind: t.kind, channel: s.channel, patientRef: s.patientRef, answersSha256: s.answersSha256, submittedAt: s.submittedAt };
}
