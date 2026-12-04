// KVF 1.10 forms: a template may carry its full wording (long consent text, AR and EN) and the signature's template digest covers it; a template without a
// body keeps exactly its earlier digest; legal review is configurable per template (a non-consent signed form may opt out, a consent form never can).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson, needsLegalReview, nextVersion, publishTemplate, submitForm, templateDigest, checkTemplate } from "../src/index.ts";
import type { FormTemplate } from "../src/index.ts";

const T0 = "2027-01-10T08:00:00.000Z";
const base = (x: Partial<FormTemplate> = {}): FormTemplate => ({ templateRef: "tpl_consent", version: 1, product: "RADIOLOGY", orgRef: "org_1", kind: "CONSENT", title: { en: "Consent to contrast", ar: "الموافقة على الصبغة" }, status: "DRAFT", authoredBy: "PROVIDER", requiresSignature: true,
  fields: [{ id: "agree", kind: "YES_NO", label: { en: "I agree", ar: "أوافق" }, required: true }, { id: "sig", kind: "SIGNATURE", label: { en: "Signature", ar: "التوقيع" }, required: true }], ...x });
const LONG_EN = "I understand the benefits and risks of the contrast medium. ".repeat(20), LONG_AR = "أفهم فوائد ومخاطر مادة التباين. ".repeat(30);

test("a template without a body keeps its earlier digest exactly; the full wording changes the digest and is signed against", () => {
  const t = base();
  const old = createHash("sha256").update(canonicalJson({ r: t.templateRef, v: t.version, t: t.title, f: t.fields })).digest("hex");
  assert.equal(templateDigest(t), old, "existing Radiology and Dental templates keep their digests");
  const withBody = base({ body: { en: LONG_EN, ar: LONG_AR } }); assert.ok(LONG_EN.length > 500 && LONG_AR.length > 500);
  checkTemplate(withBody); assert.notEqual(templateDigest(withBody), old);
  assert.notEqual(templateDigest(withBody), templateDigest(base({ body: { en: LONG_EN + " Changed.", ar: LONG_AR } })), "any change in the wording changes the digest");
  const pub = publishTemplate(withBody, { by: "dr_1", at: T0, legalReviewRef: "LR-1" });
  const s = submitForm(pub, { submissionId: "s1", patientRef: "pk1", channel: "PATIENT_APP", answers: { agree: true, sig: "data:image/png;base64,AAAA" }, at: T0, signature: { data: "data:image/png;base64,AAAA", by: "PATIENT", signerName: "Synthetic Patient" } } as never);
  assert.equal(s.signature!.templateSha256, templateDigest(withBody));
  assert.throws(() => checkTemplate(base({ body: { en: LONG_EN, ar: "" } })), /English and Arabic/);
  assert.equal(nextVersion(pub, { body: { en: LONG_EN, ar: LONG_AR } }).version, 2);
});

test("legal review per template: default every signed form; a non-consent signed form may opt out; a consent form always needs it", () => {
  assert.equal(needsLegalReview(base()), true);
  assert.throws(() => publishTemplate(base(), { by: "dr_1", at: T0 }), (e: any) => e.code === "LEGAL_REVIEW_REQUIRED");
  assert.throws(() => checkTemplate(base({ requiresLegalReview: false })), /consent form always needs/);
  const intake = base({ kind: "INTAKE", templateRef: "tpl_intake", requiresLegalReview: false });
  assert.equal(needsLegalReview(intake), false); assert.equal(publishTemplate(intake, { by: "dr_1", at: T0 }).status, "PUBLISHED");
  assert.equal(needsLegalReview(base({ kind: "INTAKE" })), true, "signed and not configured: as before");
  assert.equal(needsLegalReview(base({ kind: "QUESTIONNAIRE", requiresSignature: false, fields: [{ id: "q", kind: "TEXT", label: { en: "Q", ar: "س" } }] })), false);
});
