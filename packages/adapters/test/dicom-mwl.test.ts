import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSyntheticCt, buildReportSr, decodePart10, str, tag, newUid, isDicomUid, buildWorklistItem, mppsToExamEvent, SOP } from "../src/index.ts";
import { examMachine } from "@kiorly/radiology-domain";

const id = { studyInstanceUid: newUid(), accessionNumber: "ACC9", patientId: "P9", patientName: "TEST^SYNTHETIC", studyDateTime: "2027-02-03T04:05:06Z" };

test("DICOM encode/decode round trip: synthetic CT, SR with nested sequences, UTF-8 Arabic", () => {
  const ct = decodePart10(buildSyntheticCt(id).bytes);
  assert.equal(str(ct.data, tag(0x8, 0x60)), "CT"); assert.equal(str(ct.data, tag(0x20, 0xd)), id.studyInstanceUid); assert.equal(ct.data.get(tag(0x28, 0x10))!.value, 16);
  assert.equal(str(ct.meta, tag(0x2, 0x10)), "1.2.840.10008.1.2.1");
  const sr = decodePart10(buildReportSr(id, { reportId: "r", versionNo: 1, releasedAt: "2027-02-03T04:05:06Z", verified: false, technique: "", findings: "نتيجة", impression: "طبيعي" }).bytes);
  assert.equal(str(sr.data, tag(0x40, 0xa493)), "UNVERIFIED"); assert.equal(str(sr.meta, tag(0x2, 0x2)), SOP.BASIC_TEXT_SR);
  assert.equal((sr.data.get(tag(0x40, 0xa730))!.value as unknown[]).length, 2);
  assert.ok(isDicomUid(newUid()) && !isDicomUid("1.2..3") && !isDicomUid("abc"));
  assert.throws(() => decodePart10(Buffer.alloc(200)), /not a DICOM/);
});

test("modality worklist item: scheduled step, station AE, accession and a Study UID the images will carry", () => {
  const w = buildWorklistItem({ accessionNumber: "KX-2027-0001", patientId: "P1", patientName: "TEST^WORKLIST", patientBirthDate: "19900101", patientSex: "F", modality: "CT", scheduledStartIso: "2027-02-03T09:30:00Z", scheduledStationAet: "CT_ROOM1", requestedProcedureId: "RP1", procedureDescription: "CT chest" });
  assert.equal(w.fileName, "KX-2027-0001.wl"); assert.ok(isDicomUid(w.studyInstanceUid));
  const d = decodePart10(w.bytes); assert.equal(str(d.data, tag(0x8, 0x50)), "KX-2027-0001"); assert.equal(str(d.data, tag(0x20, 0xd)), w.studyInstanceUid);
  const sps = (d.data.get(tag(0x40, 0x100))!.value as Map<number, any>[])[0]!;
  assert.equal(sps.get(tag(0x40, 0x1)).value, "CT_ROOM1"); assert.equal(sps.get(tag(0x40, 0x2)).value, "20270203"); assert.equal(sps.get(tag(0x40, 0x3)).value, "093000"); assert.equal(sps.get(tag(0x40, 0x20)).value, "SCHEDULED");
  assert.throws(() => buildWorklistItem({ accessionNumber: "A", patientId: "P", patientName: "N", modality: "CT", scheduledStartIso: "2027-02-03T09:30:00Z", scheduledStationAet: "WAY_TOO_LONG_AE_TITLE", requestedProcedureId: "R", procedureDescription: "d" }), /AE title/);
  assert.throws(() => buildWorklistItem({ accessionNumber: "A", patientId: "P", patientName: "N", modality: "ct", scheduledStartIso: "2027-02-03T09:30:00Z", scheduledStationAet: "OK", requestedProcedureId: "R", procedureDescription: "d" }), /modality/);
});

test("MPPS maps onto events the exam state machine really has; unknown status is rejected", () => {
  const uid = newUid();
  for (const [status, event] of [["IN PROGRESS", "start"], ["COMPLETED", "complete_acquisition"], ["DISCONTINUED", "mark_incomplete"]] as const) {
    const e = mppsToExamEvent({ sopInstanceUid: uid, status, accessionNumber: "A", stationAet: "S" }).event;
    assert.equal(e, event); assert.ok(Object.values(examMachine.transitions).some((t) => event in (t as object)), event);
  }
  assert.throws(() => mppsToExamEvent({ sopInstanceUid: uid, status: "WEIRD" as any, accessionNumber: "A", stationAet: "S" }), /unknown MPPS/);
  assert.throws(() => mppsToExamEvent({ sopInstanceUid: "x", status: "COMPLETED", accessionNumber: "A", stationAet: "S" }), /UID/);
});
