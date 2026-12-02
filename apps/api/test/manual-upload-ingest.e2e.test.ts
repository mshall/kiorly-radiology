// PACS outage fallback: a technologist uploads the DICOM by hand. The image must reach the examination the same way a PACS-delivered study does
// (reconciled against the accession and patient, linked, ACQUIRED -> IMAGES_RECEIVED, ImagingStudyReceived emitted), otherwise the exam is stuck at ACQUIRED.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, dicomLike, fullFlow, integrity, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "mup" }); });
after(async () => { await w.close(); });

test("a manual DICOM upload on an acquired exam links the study and moves it to IMAGES_RECEIVED; a repeat is a duplicate; QC can follow", async () => {
  const f = await fullFlow(w, S, { hh: "09", until: "acquired" });
  const b = dicomLike("MANU"); const up = await w.app.manualUpload(who.tech(S.orgId), f.examId, { bytes: b, declaredSha256: integrity(b) });
  assert.equal(up.kind, "DICOM");
  const ex = await w.db.system(async (c) => (await c.query("select state from exams where id=$1", [f.examId])).rows[0]);
  assert.equal(ex.state, "IMAGES_RECEIVED");
  const refs = await w.db.system(async (c) => (await c.query("select study_instance_uid, reconciliation from study_refs where exam_id=$1", [f.examId])).rows);
  assert.equal(refs.length, 1); assert.equal(refs[0].reconciliation, "MATCHED");
  const ev = await w.db.system(async (c) => (await c.query("select count(*)::int n from outbox where event->>'name'='ImagingStudyReceived' and event->'payload'->>'examId'=$1", [f.examId])).rows[0].n);
  assert.equal(ev, 1);
  assert.equal((await w.app.manualUpload(who.tech(S.orgId), f.examId, { bytes: b, declaredSha256: integrity(b) })).duplicate, true);
  await w.app.qualityControl(who.tech(S.orgId), f.examId, true);
});

test("a scanned PDF is stored as a document and does not change the examination state", async () => {
  const f = await fullFlow(w, S, { hh: "10", until: "acquired" });
  const pdf = new TextEncoder().encode("%PDF-1.4 synthetic"); const up = await w.app.manualUpload(who.tech(S.orgId), f.examId, { bytes: pdf, declaredSha256: integrity(pdf) });
  assert.equal(up.kind, "PDF");
  assert.equal((await w.db.system(async (c) => (await c.query("select state from exams where id=$1", [f.examId])).rows[0])).state, "ACQUIRED");
});
