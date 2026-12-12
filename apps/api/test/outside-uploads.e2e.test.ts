// R06 patient and referrer uploads: refused without the malware scanner (fail closed); each instance must be readable DICOM of a storage class from the
// declared study (type check), verified clean (EICAR quarantined); submitted uploads wait for reception, are not part of the record until accepted, and a
// rejection needs a reason; a referrer uploads only for a referral that names them with an active consented link; nobody adds to another's upload.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { providers } from "@kiorly/engines";
import { buildSyntheticCt } from "@kiorly/radiology-adapters";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let f: any;
const adm = () => who.admin(S.orgId), me = () => who.patient(S.orgId, S.patientKey);
const study = (uid: string, name = "SYN^THETIC") => ({ studyInstanceUid: uid, accessionNumber: "EXT1", patientId: "EXT-ID", patientName: name, studyDateTime: "2026-10-01T08:00:00Z" });
const inst = (ct: { bytes: Buffer; sopInstanceUid: string }) => ({ sopInstanceUid: ct.sopInstanceUid, bytes: ct.bytes.toString("base64"), declaredSha256: createHash("sha256").update(ct.bytes).digest("hex") });
const start = { studyInstanceUid: "1.2.840.55.1", modality: "CT", originInstitution: "Synthetic Other Hospital", studyDate: "2026-10-01" };
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "oup" }); f = await fullFlow(w, S, { hh: "09" }); });
after(async () => { await w?.close(); });

test("patient upload: scanner required; type, study and malware checks; waits for reception; accepted becomes part of the record", async () => {
  const s = await w.app.patientStartUpload(me(), start);
  const ct = buildSyntheticCt(study("1.2.840.55.1")); const series = ct.seriesInstanceUid;
  await rejectsCode(w.app.patientAddUpload(me(), s.importId, { seriesInstanceUid: series, instances: [inst(ct)] }), "SCANNER_REQUIRED");
  await w.app.setConfig({ ...adm(), role: "KIORLY_ADMIN" }, "flags", { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.upload_scan"], gateEvidence: { "radiology.enabled": "G", "radiology.marketplace": "G", "radiology.upload_scan": "G-test" } }, "scanner on");
  await w.app.providerSettings(adm(), "malware_scan", { mode: "simulated", adapter: "", settings: {} });
  const notDicom = Buffer.from("just a jpeg pretending"); await rejectsCode(w.app.patientAddUpload(me(), s.importId, { seriesInstanceUid: series, instances: [{ sopInstanceUid: "1.2.3.4", bytes: notDicom.toString("base64"), declaredSha256: "0".repeat(64) }] }), "UPLOAD_TYPE_REJECTED");
  const other = buildSyntheticCt(study("1.2.840.55.9")); await rejectsCode(w.app.patientAddUpload(me(), s.importId, { seriesInstanceUid: other.seriesInstanceUid, instances: [inst(other)] }), "UPLOAD_TYPE_REJECTED");
  const evil = buildSyntheticCt(study("1.2.840.55.1", providers.malware.EICAR)); await rejectsCode(w.app.patientAddUpload(me(), s.importId, { seriesInstanceUid: evil.seriesInstanceUid, instances: [inst(evil)] }), "UPLOAD_QUARANTINED");
  const someoneElse = who.patient(S.orgId, "pk-not-me"); await rejectsCode(w.app.patientAddUpload(someoneElse, s.importId, { seriesInstanceUid: series, instances: [inst(ct)] }), "NOT_FOUND");
  assert.equal((await w.app.patientAddUpload(me(), s.importId, { seriesInstanceUid: series, instances: [inst(ct)] })).stored, 1);
  assert.equal((await w.app.patientFinishUpload(me(), s.importId)).state, "PENDING_REVIEW");
  assert.equal((await w.app.patientOutsideStudies(who.reception(S.orgId), S.patientKey)).studies.length, 0, "not part of the record before review");
  assert.equal((await w.app.pendingUploads(who.reception(S.orgId))).uploads.length, 1);
  await rejectsCode(w.app.finishOutsideImport(who.reception(S.orgId), s.importId, {}), "NOT_FOUND"); /* the staff CD path cannot finish an upload */
  assert.equal((await w.app.reviewUpload(who.reception(S.orgId), s.importId, { decision: "ACCEPT" })).state, "IMPORTED");
  assert.equal((await w.app.patientOutsideStudies(who.reception(S.orgId), S.patientKey)).studies[0]!.source, "PATIENT_UPLOAD");
});

test("referrer upload: only for a referral that names them with an active consented link; rejection needs a reason", async () => {
  const link = await w.app.issueReferrerPortalLink(who.reception(S.orgId), f.refId, { consentRef: "patient-consent-synthetic-up", days: 7 });
  const ref = { userId: "referrer:acct-1", orgId: S.orgId, role: "REFERRER", permissions: [], departmentIds: [], referrerRef: link.referrerRef } as never;
  const stranger = { userId: "referrer:acct-2", orgId: S.orgId, role: "REFERRER", permissions: [], departmentIds: [], referrerRef: "someone-else" } as never;
  await rejectsCode(w.app.referrerStartUpload(stranger, f.refId, { ...start, studyInstanceUid: "1.2.840.55.2" }), "NOT_FOUND");
  const s = await w.app.referrerStartUpload(ref, f.refId, { ...start, studyInstanceUid: "1.2.840.55.2" });
  const ct = buildSyntheticCt(study("1.2.840.55.2"));
  assert.equal((await w.app.referrerAddUpload(ref, s.importId, { seriesInstanceUid: ct.seriesInstanceUid, instances: [inst(ct)] })).stored, 1);
  await rejectsCode(w.app.patientAddUpload(me(), s.importId, { seriesInstanceUid: ct.seriesInstanceUid, instances: [inst(ct)] }), "NOT_FOUND");
  assert.equal((await w.app.referrerFinishUpload(ref, s.importId)).state, "PENDING_REVIEW");
  await rejectsCode(w.app.reviewUpload(who.reception(S.orgId), s.importId, { decision: "REJECT" }), "REASON_REQUIRED");
  assert.equal((await w.app.reviewUpload(who.reception(S.orgId), s.importId, { decision: "REJECT", reason: "not this patient's study" })).state, "REJECTED");
  await w.app.revokeReferrerPortalLink(who.reception(S.orgId), link.linkId);
  await rejectsCode(w.app.referrerStartUpload(ref, f.refId, { ...start, studyInstanceUid: "1.2.840.55.3" }), "NOT_FOUND");
});
