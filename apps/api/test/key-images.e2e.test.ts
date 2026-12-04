// R08 key images: marked on images of the exam's own study, with labels and normalised annotations, sealed with the report text (a later change breaks
// nothing: the seal covers them), and listed in the released document (HTML) in both languages. Images from another study are refused.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, dicomLike, fullFlow, integrity, rejectsCode } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { checkKeyImages } from "@kiorly/radiology-domain";

let w: World; let S: Site; let f: any; let reportId = ""; const study = `1.2.840.${Date.now()}`;
before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "kim" });
  f = await fullFlow(w, S, { hh: "09", until: "acquired" }); const b = dicomLike("KKKK"); w.pacs.registerStudyPatient(study, S.patientKey);
  await w.app.ingestStudy(f.tech, f.examId, { studyInstanceUid: study, seriesInstanceUid: `${study}.1`, instances: [{ sopInstanceUid: `${study}.1.1`, bytes: b, declaredSha256: integrity(b) }] });
  await w.app.qualityControl(f.tech, f.examId, true); reportId = (await w.app.assignReport(f.rad, f.examId, f.rad.userId)).reportId;
});
after(async () => { await w?.close(); });

test("domain: limits, UIDs, positions inside the image, one entry per image and frame", () => {
  const k = { studyInstanceUid: "1.2.3", seriesInstanceUid: "1.2.3.1", sopInstanceUid: "1.2.3.1.1", label: "nodule" };
  assert.deepEqual(checkKeyImages([{ ...k, annotations: [{ kind: "ARROW", x: 0.4, y: 0.6 }] }], ["1.2.3"])[0]!.annotations, [{ kind: "ARROW", x: 0.4, y: 0.6 }]);
  assert.throws(() => checkKeyImages([k], ["9.9"]), (e: any) => e.code === "KEY_IMAGE_NOT_IN_STUDY");
  assert.throws(() => checkKeyImages([{ ...k, annotations: [{ kind: "ARROW", x: 1.4, y: 0.6 }] }], ["1.2.3"]), (e: any) => e.code === "INVALID_KEY_IMAGES");
  assert.throws(() => checkKeyImages([{ ...k, annotations: [{ kind: "ELLIPSE", x: 0.4, y: 0.6 }] }], ["1.2.3"]));
  assert.throws(() => checkKeyImages([k, k], ["1.2.3"]), /twice/);
  assert.throws(() => checkKeyImages(Array.from({ length: 13 }, (_, i) => ({ ...k, sopInstanceUid: `1.2.3.1.${i + 1}` })), ["1.2.3"]));
});

test("report: key images of the exam's study are sealed with the text and listed in the released document", async () => {
  const text = { language: "en", technique: "synthetic", findings: "8 mm nodule right upper lobe (synthetic)", impression: "indeterminate nodule (synthetic)" };
  await rejectsCode(w.app.saveReportDraft(f.rad, reportId, { ...text, keyImages: [{ studyInstanceUid: "1.2.840.1", seriesInstanceUid: "1.2.840.1.1", sopInstanceUid: "1.2.840.1.1.1", label: "x" }] } as never), "KEY_IMAGE_NOT_IN_STUDY");
  await w.app.saveReportDraft(f.rad, reportId, { ...text, keyImages: [{ studyInstanceUid: study, seriesInstanceUid: `${study}.1`, sopInstanceUid: `${study}.1.1`, label: "Nodule, right upper lobe", annotations: [{ kind: "ELLIPSE", x: 0.62, y: 0.31, w: 0.05, h: 0.05 }, { kind: "TEXT", x: 0.7, y: 0.25, text: "8 mm" }] }] } as never);
  await w.app.signReport(f.rad, reportId); await w.app.releaseReport(f.rad, reportId);
  const v = (await w.db.system((c) => c.query("select data from report_versions where report_id=$1 order by version_no desc limit 1", [reportId]))).rows[0].data;
  assert.equal(v.content.keyImages.length, 1, "stored in the sealed content");
  const doc = await w.app.sealedDocument(f.rad, reportId, "html"); const html = doc.body.toString();
  assert.match(html, /Key images/); assert.match(html, /Nodule, right upper lobe/); assert.match(html, /TEXT &quot;8 mm&quot;/);
});
