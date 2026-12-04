import { randomUUID } from "node:crypto";
import { DomainError } from "@kiorly/radiology-domain";
import { DomainError as VfError, VERTICAL_AGGREGATES, checkTemplate, diffAnswers, emitOutboxEvent, formSubmittedData, nextVersion, publishTemplate, retireTemplate, submitForm } from "@kiorly/vertical-framework";
import type { Answers, FormChannel, FormSubmission, FormTemplate } from "@kiorly/vertical-framework";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { requireFeature, flagOn } from "./pacs-integration.ts";
import { contractPort, verticalRoutedWhen, FLAG_VERTICAL_EVENTS } from "./wire.ts";

/**
 * S03 digital intake (Radiology side) on the shared KVF `forms` engine: medical-history, imaging-safety questionnaire, intake and consent forms written by
 * the centre (bilingual), versioned; a form that collects a signature is published only with the legal-review reference of its wording (human gate);
 * submissions from the front desk, a clinic tablet (KIOSK) or the patient app are checked against the published version, signed by the patient or a guardian,
 * kept with a digest, and compared with the previous one so staff see what changed. FormSubmitted carries no answers. radiology.digital_forms ON by default.
 */
const FLAG = "radiology.digital_forms";
const conv = (e: unknown): never => { if (e instanceof VfError) throw new DomainError(e.code, e.message); throw e; };
const rowToTemplate = (r: Record<string, any>, orgId: string): FormTemplate => ({ templateRef: r.template_ref, version: Number(r.version), product: "RADIOLOGY", orgRef: orgId, kind: r.kind, title: r.title, fields: r.fields,
  requiresSignature: !!r.requires_signature, status: r.status, authoredBy: "PROVIDER", ...(r.approved_by ? { approvedBy: r.approved_by } : {}), ...(r.legal_review_ref ? { legalReviewRef: r.legal_review_ref } : {}),
  ...(r.published_at ? { publishedAt: new Date(r.published_at).toISOString() } : {}), ...(r.body ? { body: r.body } : {}), ...(r.requires_legal_review !== null && r.requires_legal_review !== undefined ? { requiresLegalReview: !!r.requires_legal_review } : {}) });
const rowToSubmission = (r: Record<string, any>, orgId: string): FormSubmission => ({ submissionId: r.id, templateRef: r.template_ref, templateVersion: Number(r.template_version), orgRef: orgId, patientRef: r.patient_key,
  channel: r.channel, answers: r.answers, answersSha256: r.answers_sha256, submittedAt: new Date(r.submitted_at).toISOString(), ...(r.signature ? { signature: r.signature } : {}), ...(r.supersedes ? { supersedes: r.supersedes } : {}) });

export function formsApi(d: Deps) {
  const { db } = d;
  async function latest(c: Tx, orgId: string, ref: string, status?: string) {
    return (await c.query("select * from form_templates where org_id=$1 and template_ref=$2 and ($3::text is null or status=$3) order by version desc limit 1", [orgId, ref, status ?? null])).rows[0];
  }
  /** A new form (version 1, DRAFT) or a new DRAFT version of an existing one (the published version stays as it was). */
  async function saveFormDraft(p: Principal, i: { templateRef?: unknown; kind?: unknown; title?: unknown; fields?: unknown; requiresSignature?: unknown; body?: unknown; requiresLegalReview?: unknown }) {
    requirePermission(p, "radiology.admin");
    if (typeof i.templateRef !== "string" || !/^[a-z0-9_-]{2,60}$/.test(i.templateRef)) throw new DomainError("INVALID_INPUT", "templateRef: 2 to 60 lower-case letters, digits, - or _");
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG);
      const cur = await latest(c, p.orgId, i.templateRef as string);
      let t: FormTemplate;
      const extra = { ...(i.body !== undefined ? { body: i.body as never } : {}), ...(typeof i.requiresLegalReview === "boolean" ? { requiresLegalReview: i.requiresLegalReview } : {}) };
      try {
        if (cur && cur.status === "DRAFT") t = { ...rowToTemplate(cur, p.orgId), ...(i.title ? { title: i.title as never } : {}), ...(i.fields ? { fields: i.fields as never } : {}), ...(i.requiresSignature !== undefined ? { requiresSignature: !!i.requiresSignature } : {}), ...(i.kind ? { kind: i.kind as never } : {}), ...extra };
        else if (cur) t = nextVersion(rowToTemplate(cur, p.orgId), { ...(i.title ? { title: i.title as never } : {}), ...(i.fields ? { fields: i.fields as never } : {}), ...(i.requiresSignature !== undefined ? { requiresSignature: !!i.requiresSignature } : {}), ...extra });
        else t = { templateRef: i.templateRef as string, version: 1, product: "RADIOLOGY", orgRef: p.orgId, kind: i.kind as never, title: i.title as never, fields: i.fields as never, requiresSignature: !!i.requiresSignature, status: "DRAFT", authoredBy: "PROVIDER", ...extra };
        checkTemplate(t);
      } catch (e) { return conv(e); }
      await c.query(`insert into form_templates(org_id,template_ref,version,kind,title,fields,requires_signature,status,created_by,body,requires_legal_review) values($1,$2,$3,$4,$5,$6,$7,'DRAFT',$8,$9,$10)
        on conflict (org_id, template_ref, version) do update set kind=excluded.kind, title=excluded.title, fields=excluded.fields, requires_signature=excluded.requires_signature, body=excluded.body, requires_legal_review=excluded.requires_legal_review where form_templates.status='DRAFT'`,
        [p.orgId, t.templateRef, t.version, t.kind, JSON.stringify(t.title), JSON.stringify(t.fields), !!t.requiresSignature, p.userId, t.body ? JSON.stringify(t.body) : null, t.requiresLegalReview ?? null]);
      await audit(c, p.orgId, p.userId, "FORM_DRAFTED", "form", t.templateRef, { version: t.version });
      return { templateRef: t.templateRef, version: t.version, status: "DRAFT" };
    });
  }
  async function publishForm(p: Principal, templateRef: string, i: { legalReviewRef?: unknown }) {
    requirePermission(p, "radiology.admin"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG);
      const cur = await latest(c, p.orgId, templateRef, "DRAFT"); if (!cur) throw new DomainError("NOT_FOUND", "draft form");
      let t: FormTemplate; try { t = publishTemplate(rowToTemplate(cur, p.orgId), { by: p.userId, at: now, ...(typeof i.legalReviewRef === "string" ? { legalReviewRef: i.legalReviewRef } : {}) }); } catch (e) { return conv(e); }
      await c.query("update form_templates set status='RETIRED' where org_id=$1 and template_ref=$2 and status='PUBLISHED'", [p.orgId, templateRef]);
      await c.query("update form_templates set status='PUBLISHED', approved_by=$4, legal_review_ref=$5, published_at=$6 where org_id=$1 and template_ref=$2 and version=$3", [p.orgId, templateRef, t.version, t.approvedBy, t.legalReviewRef ?? null, now]);
      await audit(c, p.orgId, p.userId, "FORM_PUBLISHED", "form", templateRef, { version: t.version, legalReviewRef: t.legalReviewRef ?? null });
      return { templateRef, version: t.version, status: "PUBLISHED" };
    });
  }
  async function retireForm(p: Principal, templateRef: string) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      const cur = await latest(c, p.orgId, templateRef, "PUBLISHED"); if (!cur) throw new DomainError("NOT_FOUND", "published form");
      try { retireTemplate(rowToTemplate(cur, p.orgId)); } catch (e) { return conv(e); }
      await c.query("update form_templates set status='RETIRED' where org_id=$1 and template_ref=$2 and version=$3", [p.orgId, templateRef, cur.version]);
      await audit(c, p.orgId, p.userId, "FORM_RETIRED", "form", templateRef, { version: Number(cur.version) });
      return { templateRef, version: Number(cur.version), status: "RETIRED" };
    });
  }
  async function listForms(p: Principal) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => ({ forms: (await c.query("select * from form_templates where org_id=$1 order by template_ref, version desc", [p.orgId])).rows.map((r) => rowToTemplate(r, p.orgId)) }));
  }
  /** Submits the published version for a patient. The previous submission of the same form is superseded and the differences returned for the staff review. */
  async function submitFormFor(p: Principal, templateRef: string, i: { patientKey?: unknown; examId?: unknown; channel?: unknown; answers?: unknown; patientIsMinor?: unknown; signature?: unknown }) {
    requirePermission(p, "radiology.register"); const now = d.now();
    if (typeof i.patientKey !== "string") throw new DomainError("INVALID_INPUT", "patientKey is required");
    const channel = (i.channel ?? "STAFF") as FormChannel; if (!["PATIENT_APP", "KIOSK", "STAFF"].includes(channel)) throw new DomainError("INVALID_INPUT", "channel");
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG);
      if (!(await c.query("select 1 from patients where patient_key=$1", [i.patientKey])).rowCount) throw new DomainError("NOT_FOUND", "patient");
      if (i.examId !== undefined && !(await c.query("select 1 from exams where id=$1 and patient_key=$2", [i.examId, i.patientKey])).rowCount) throw new DomainError("NOT_FOUND", "exam");
      const cur = await latest(c, p.orgId, templateRef, "PUBLISHED"); if (!cur) throw new DomainError("TEMPLATE_NOT_PUBLISHED", "this form is not published and cannot be filled in");
      const t = rowToTemplate(cur, p.orgId);
      const prevRow = (await c.query("select * from form_submissions where org_id=$1 and patient_key=$2 and template_ref=$3 order by submitted_at desc limit 1", [p.orgId, i.patientKey, templateRef])).rows[0];
      const previous = prevRow ? rowToSubmission(prevRow, p.orgId) : undefined;
      let s: FormSubmission;
      try { s = submitForm(t, { submissionId: `fs_${randomUUID().slice(0, 12)}`, patientRef: i.patientKey as string, channel, answers: (i.answers ?? {}) as Answers, at: now, patientIsMinor: !!i.patientIsMinor, ...(previous ? { previous } : {}), ...(i.signature ? { signature: i.signature as never } : {}) }); } catch (e) { return conv(e); }
      await c.query("insert into form_submissions(org_id,id,template_ref,template_version,patient_key,exam_id,channel,answers,answers_sha256,signature,supersedes,submitted_by,submitted_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        [p.orgId, s.submissionId, s.templateRef, s.templateVersion, s.patientRef, typeof i.examId === "string" ? i.examId : null, s.channel, JSON.stringify(s.answers), s.answersSha256, s.signature ? JSON.stringify(s.signature) : null, s.supersedes ?? null, p.userId, s.submittedAt]);
      await emitOutboxEvent(c, { eventId: randomUUID(), name: "FormSubmitted", occurredAt: now, tenantId: p.orgId, idempotencyKey: `FormSubmitted:${s.submissionId}`, payload: formSubmittedData(t, s) },
        { aggregates: VERTICAL_AGGREGATES, contract: contractPort, routed: verticalRoutedWhen(await flagOn(c, p.orgId, FLAG_VERTICAL_EVENTS)), strict: process.env.KX_CONTRACT_STRICT === "1", conflictTarget: "idempotency_key" });
      await audit(c, p.orgId, p.userId, "FORM_SUBMITTED", "form_submission", s.submissionId, { templateRef, version: s.templateVersion, channel });
      return { submissionId: s.submissionId, templateVersion: s.templateVersion, answersSha256: s.answersSha256, signed: !!s.signature, changes: diffAnswers(previous?.answers, s.answers) };
    });
  }
  /** A patient's submissions of a form, newest first, each with what changed since the one before. */
  async function patientForms(p: Principal, patientKey: string, templateRef?: string) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => {
      const rows = (await c.query("select * from form_submissions where org_id=$1 and patient_key=$2 and ($3::text is null or template_ref=$3) order by template_ref, submitted_at desc limit 200", [p.orgId, patientKey, templateRef ?? null])).rows;
      return { submissions: rows.map((r, k) => { const s = rowToSubmission(r, p.orgId); const older = rows.slice(k + 1).find((x) => x.template_ref === r.template_ref); return { ...s, changes: diffAnswers(older?.answers, s.answers) }; }) };
    });
  }
  return { saveFormDraft, publishForm, retireForm, listForms, submitFormFor, patientForms };
}
