// S03 digital intake (Radiology side, KVF forms): centre-written bilingual forms, a signed form only published with its legal-review reference, versioned
// submissions from the desk, a tablet or the patient app with what changed since last time, FormSubmitted without answers, ON by default and switchable off.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "fm" }); });
after(async () => { await w.close(); });
const adm = () => who.admin(S.orgId), rec = () => who.reception(S.orgId);
const fields = [{ id: "pacemaker", kind: "YES_NO", label: { en: "Do you have a pacemaker?", ar: "هل لديك منظم لضربات القلب؟" }, required: true },
  { id: "metal", kind: "MULTI_CHOICE", label: { en: "Metal in the body", ar: "معادن في الجسم" }, options: [{ value: "implant", en: "Implant", ar: "زرعة" }, { value: "clip", en: "Clip", ar: "مشبك" }] },
  { id: "sign", kind: "SIGNATURE", label: { en: "Signature", ar: "التوقيع" } }];
const sig = { by: "PATIENT", signerName: "Synthetic Patient", data: "drawn-signature-bytes" };

test("an MRI safety questionnaire: drafted, refused for publishing without the legal review, published with it, filled twice with the changes shown", async () => {
  await rejectsCode(w.app.saveFormDraft(adm(), { templateRef: "Bad Ref", kind: "QUESTIONNAIRE", title: { en: "x", ar: "س" }, fields }), "INVALID_INPUT");
  await rejectsCode(w.app.saveFormDraft(adm(), { templateRef: "mri-safety", kind: "QUESTIONNAIRE", title: { en: "MRI safety", ar: "" }, fields }), "INVALID_INPUT");
  await w.app.saveFormDraft(adm(), { templateRef: "mri-safety", kind: "QUESTIONNAIRE", title: { en: "MRI safety", ar: "سلامة الرنين" }, fields, requiresSignature: true });
  await rejectsCode(w.app.submitFormFor(rec(), "mri-safety", { patientKey: S.patientKey, answers: { pacemaker: false } }), "TEMPLATE_NOT_PUBLISHED");
  await rejectsCode(w.app.publishForm(adm(), "mri-safety", {}), "LEGAL_REVIEW_REQUIRED");
  assert.equal((await w.app.publishForm(adm(), "mri-safety", { legalReviewRef: "LR-2027-07" })).status, "PUBLISHED");
  await rejectsCode(w.app.submitFormFor(rec(), "mri-safety", { patientKey: S.patientKey, answers: {}, signature: sig }), "ANSWER_REQUIRED");
  await rejectsCode(w.app.submitFormFor(rec(), "mri-safety", { patientKey: S.patientKey, answers: { pacemaker: false } }), "SIGNATURE_REQUIRED");
  await rejectsCode(w.app.submitFormFor(rec(), "mri-safety", { patientKey: S.patientKey, answers: { pacemaker: false }, signature: sig, patientIsMinor: true }), "GUARDIAN_REQUIRED");
  const s1 = await w.app.submitFormFor(rec(), "mri-safety", { patientKey: S.patientKey, channel: "KIOSK", answers: { pacemaker: false }, signature: sig });
  assert.equal(s1.signed, true); assert.deepEqual(s1.changes.map((x: any) => x.field), ["pacemaker"]);
  w.clock.t += 60_000;
  const s2 = await w.app.submitFormFor(rec(), "mri-safety", { patientKey: S.patientKey, channel: "PATIENT_APP", answers: { pacemaker: false, metal: ["clip"] }, signature: sig });
  assert.deepEqual(s2.changes.map((x: any) => x.field), ["metal"], "only what changed");
  const hist = await w.app.patientForms(who.radiologist(S.orgId), S.patientKey, "mri-safety"); assert.equal(hist.submissions.length, 2); assert.equal(hist.submissions[0]!.supersedes, s1.submissionId);
  const ev = (await w.db.system((c) => c.query("select event->'payload' p from outbox where org_id=$1 and event->>'name'='FormSubmitted'", [S.orgId]))).rows;
  assert.equal(ev.length, 2); assert.ok(!JSON.stringify(ev).includes("clip"), "answers never leave in the event");
});

test("a new version leaves the published one in force until it is published; retiring stops new submissions; switched off = FEATURE_DISABLED", async () => {
  await w.app.saveFormDraft(adm(), { templateRef: "mri-safety", title: { en: "MRI safety (2027)", ar: "سلامة الرنين ٢٠٢٧" } });
  const forms = (await w.app.listForms(rec())).forms.filter((f: any) => f.templateRef === "mri-safety");
  assert.deepEqual(forms.map((f: any) => [f.version, f.status]), [[2, "DRAFT"], [1, "PUBLISHED"]]);
  assert.equal((await w.app.submitFormFor(rec(), "mri-safety", { patientKey: S.patientKey, answers: { pacemaker: true }, signature: sig })).templateVersion, 1);
  await w.app.publishForm(adm(), "mri-safety", { legalReviewRef: "LR-2027-09" });
  assert.equal((await w.app.submitFormFor(rec(), "mri-safety", { patientKey: S.patientKey, answers: { pacemaker: true }, signature: sig })).templateVersion, 2);
  await w.app.retireForm(adm(), "mri-safety");
  await rejectsCode(w.app.submitFormFor(rec(), "mri-safety", { patientKey: S.patientKey, answers: { pacemaker: true }, signature: sig }), "TEMPLATE_NOT_PUBLISHED");
  await w.app.setConfig({ ...adm(), role: "KIORLY_ADMIN" }, "flags", { enabled: ["radiology.enabled", "radiology.marketplace"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" }, disabled: ["radiology.digital_forms"] }, "off");
  await rejectsCode(w.app.saveFormDraft(adm(), { templateRef: "intake", kind: "INTAKE", title: { en: "Intake", ar: "استقبال" }, fields }), "FEATURE_DISABLED");
});
