import test from "node:test";
import assert from "node:assert/strict";
import { toServiceRequest, toAppointment, toImagingStudy, toDiagnosticReport, toBundle, validateResource, FHIR_VERSION } from "../src/index.ts";

const sr = { referralId: "r1", itemId: "i1", patientKey: "pk_1", modality: "CT", procedureCode: "CT-HEAD", bodyRegion: "HEAD", status: "VERIFIED", trust: "DIGITAL_ATTESTED", priority: "URGENT" as const, clinicalIndication: "synthetic", referrerPractitionerId: "dr-1", authoredOn: "2027-01-10T08:00:00Z" };

test("FHIR R4 baseline version", () => assert.equal(FHIR_VERSION, "4.0.1"));

test("ServiceRequest: status and priority mapping, paper referrals stay draft and tagged, no direct identifiers", () => {
  const ok = toServiceRequest(sr); assert.deepEqual(validateResource(ok), []);
  assert.equal(ok.status, "active"); assert.equal(ok.priority, "urgent");
  const paper = toServiceRequest({ ...sr, status: "UNVERIFIED_EXTERNAL", trust: "UNVERIFIED_EXTERNAL", referrerPractitionerId: null });
  assert.equal(paper.status, "draft"); assert.equal(JSON.stringify(paper).includes("DIGITAL_ATTESTED"), false); assert.ok(JSON.stringify(paper).includes("UNVERIFIED_EXTERNAL"));
  for (const [state, fhir] of [["CANCELLED", "revoked"], ["FULFILLED", "completed"], ["SUPERSEDED", "revoked"], ["PARTIALLY_FULFILLED", "active"]] as const) assert.equal(toServiceRequest({ ...sr, status: state }).status, fhir);
});

test("Appointment status mapping covers every booking state", () => {
  const base = { bookingId: "b1", patientKey: "pk", start: "2027-01-11T09:00:00Z", end: "2027-01-11T09:30:00Z", serviceCode: "CT-HEAD", locationId: "loc1" };
  const map: Record<string, string> = { REQUESTED: "proposed", CONFIRMED: "booked", CHECKED_IN: "arrived", COMPLETED: "fulfilled", NO_SHOW: "noshow", CANCELLED: "cancelled", RESCHEDULED: "cancelled", REJECTED: "cancelled" };
  for (const [s, f] of Object.entries(map)) { const a = toAppointment({ ...base, state: s }); assert.equal(a.status, f); assert.deepEqual(validateResource(a), []); }
});

test("ImagingStudy uses the DICOM modality system and carries the accession", () => {
  const s = toImagingStudy({ examId: "e1", patientKey: "pk", studyInstanceUid: "1.2.3", accession: "RAD1202700000001", modality: "CT", instanceCount: 10, seriesCount: 2, started: "2027-01-11T09:00:00Z" });
  assert.deepEqual(validateResource(s), []); assert.ok(JSON.stringify(s).includes("RAD1202700000001"));
  assert.ok(validateResource({ ...s, modality: [{ system: "x", code: "CT" }] }).some((p) => /DICOM/.test(p)));
});

test("DiagnosticReport: preliminary until signed; amendment corrected; addendum appended; superseded original flagged; withdrawn entered-in-error", () => {
  const base = { reportId: "rp", versionNo: 1, kind: "ORIGINAL" as const, state: "DRAFT", patientKey: "pk", issued: "2027-01-10T10:00:00Z", findings: "f", impression: "i", language: "en", performerPractitionerId: "rad-1", studyId: "e1", supersedesVersionNo: null };
  assert.equal(toDiagnosticReport(base).status, "preliminary"); assert.equal(toDiagnosticReport(base).issued, undefined);
  assert.equal(toDiagnosticReport({ ...base, state: "RELEASED" }).status, "final");
  assert.equal(toDiagnosticReport({ ...base, kind: "AMENDMENT", versionNo: 2, state: "RELEASED", supersedesVersionNo: 1 }).status, "corrected");
  assert.equal(toDiagnosticReport({ ...base, kind: "ADDENDUM", versionNo: 2, state: "RELEASED" }).status, "appended");
  assert.ok(JSON.stringify(toDiagnosticReport({ ...base, state: "SUPERSEDED" })).includes("urn:kiorly:superseded"));
  assert.equal(toDiagnosticReport({ ...base, state: "ENTERED_IN_ERROR" }).status, "entered-in-error");
  for (const st of ["DRAFT", "SIGNED", "RELEASED", "SUPERSEDED", "ENTERED_IN_ERROR"]) assert.deepEqual(validateResource(toDiagnosticReport({ ...base, state: st })), []);
});

test("validator rejects bad status, missing elements and direct identifiers", () => {
  assert.ok(validateResource({ resourceType: "Appointment", id: "x", status: "weird", participant: [] }).some((p) => /value set/.test(p)));
  assert.ok(validateResource({ resourceType: "ServiceRequest", id: "x", status: "active" }).length >= 3);
  assert.ok(validateResource({ resourceType: "ImagingStudy", id: "x", status: "available", subject: {}, name: "Jane Doe", modality: [] }).some((p) => /direct identifier/.test(p)));
  const b = toBundle([toServiceRequest(sr)]); assert.deepEqual(validateResource(b), []);
});
