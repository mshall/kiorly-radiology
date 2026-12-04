// R06 outside imaging import: identity method and consent first; batches checked against their declared hash into the PACS under an outside accession;
// a re-sent instance is a duplicate; a locally acquired or already imported study is refused; the imported study appears with the patient's priors.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, dicomLike, fullFlow, integrity, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let f: any;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "oix" }); f = await fullFlow(w, S, { hh: "09" }); await w.db.system((c) => c.query("insert into study_refs(org_id,exam_id,study_instance_uid,accession,instance_count,reconciliation) select org_id, exam_id, '1.2.840.99.9', accession, 1, reconciliation from study_refs where exam_id=$1 limit 1", [f.examId]));  /* a second local study with a DICOM-style UID */ });
after(async () => { await w?.close(); });
const rec = () => who.reception(S.orgId);
const inst = (uid: string, s: string) => { const b = dicomLike(s); return { sopInstanceUid: uid, bytes: Buffer.from(b).toString("base64"), declaredSha256: integrity(b) }; };
const base = { source: "CD", identityMethod: "ID_DOCUMENT_CHECKED", consentRef: "synthetic-consent-cd-1", studyInstanceUid: "1.2.840.99.1", modality: "CT", originInstitution: "Synthetic Other Centre", studyDate: "2026-11-02" };

test("checks first; batches stored with an outside accession; duplicates counted; completed import shows with the priors", async () => {
  await rejectsCode(w.app.startOutsideImport(rec(), { ...base, patientKey: S.patientKey, identityMethod: "LOOKS_RIGHT" }), "IDENTITY_CHECK_REQUIRED");
  await rejectsCode(w.app.startOutsideImport(rec(), { ...base, patientKey: S.patientKey, consentRef: "" }), "CONSENT_REQUIRED");
  await rejectsCode(w.app.startOutsideImport(rec(), { ...base, patientKey: S.patientKey, studyInstanceUid: "1.2.840.99.9" }), "STUDY_IS_LOCAL");
  const s = await w.app.startOutsideImport(rec(), { ...base, patientKey: S.patientKey }); assert.match(s.accession, /^X[0-9A-F]{15}$/);
  await rejectsCode(w.app.finishOutsideImport(rec(), s.importId, {}), "NO_INSTANCES");
  const bad = inst("1.2.840.99.1.1.1", "AAAA"); await rejectsCode(w.app.addOutsideInstances(rec(), s.importId, { seriesInstanceUid: "1.2.840.99.1.1", instances: [{ ...bad, declaredSha256: "0".repeat(64) }] }), "INTEGRITY_FAILED");
  const a = await w.app.addOutsideInstances(rec(), s.importId, { seriesInstanceUid: "1.2.840.99.1.1", instances: [inst("1.2.840.99.1.1.1", "AAAA"), inst("1.2.840.99.1.1.2", "BBBB")] }); assert.equal(a.stored, 2);
  const again = await w.app.addOutsideInstances(rec(), s.importId, { seriesInstanceUid: "1.2.840.99.1.1", instances: [inst("1.2.840.99.1.1.2", "BBBB")] }); assert.equal(again.duplicate, 1); assert.equal(again.total, 2);
  const done = await w.app.finishOutsideImport(rec(), s.importId, {}); assert.equal(done.state, "IMPORTED"); assert.equal(done.instances, 2);
  await rejectsCode(w.app.addOutsideInstances(rec(), s.importId, { seriesInstanceUid: "1.2.840.99.1.1", instances: [inst("1.2.840.99.1.1.3", "CCCC")] }), "INVALID_TRANSITION");
  await rejectsCode(w.app.startOutsideImport(rec(), { ...base, patientKey: S.patientKey }), "DUPLICATE");
  const pr = await w.app.examPriors(who.radiologist(S.orgId), f.examId); assert.equal(pr.outside[0]!.accession, s.accession); assert.equal(pr.outside[0]!.originInstitution, "Synthetic Other Centre");
  assert.equal((await w.app.patientOutsideStudies(rec(), S.patientKey)).studies.length, 1);
});

test("an abandoned import needs a reason and is not listed", async () => {
  const s = await w.app.startOutsideImport(rec(), { ...base, patientKey: S.patientKey, studyInstanceUid: "1.2.840.99.2" });
  await rejectsCode(w.app.finishOutsideImport(rec(), s.importId, { abandon: true }), "REASON_REQUIRED");
  assert.equal((await w.app.finishOutsideImport(rec(), s.importId, { abandon: true, reason: "disc unreadable" })).state, "ABANDONED");
  assert.equal((await w.app.patientOutsideStudies(rec(), S.patientKey)).studies.length, 1);
});
