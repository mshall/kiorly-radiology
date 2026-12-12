// Depth Master V3, slice K2: section 12.1 Radiology deep acceptance test and T13 (daily workflow, exception, recovery). Real Postgres (a private database per file).
// An independent centre and an integrated hospital department run the same flow side by side; one machine breaks down and its booking is moved to another machine;
// a released report is amended while a referrer and a patient hold share links; share access expires and is revoked; image access is short-lived and bound to one
// study and one user. Each party must see only its own scope, and every recipient must end up on the latest released revision.
// Synthetic data only, simulated PACS, nothing leaves the test process.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, rejectsCode, slot, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let A: Site; let D: Site;
const eventsOf = async (orgId: string, name: string) => (await w.db.system(async (c) => (await c.query("select event from outbox where org_id=$1 and event->>'name'=$2", [orgId, name])).rows)).length;
const audits = async (orgId: string, action: string) => (await w.db.system(async (c) => (await c.query("select detail from audit_log where org_id=$1 and action=$2 order by at", [orgId, action])).rows)).map((r) => r.detail as Record<string, unknown> | null);

before(async () => {
  w = await createWorld();
  A = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "k2ind" });
  D = await buildSite(w, { structure: "INTEGRATED_DEPARTMENT", connected: false, label: "k2dept" });
});
after(async () => { await w?.close(); });

test("1. an independent centre and an integrated department run the same flow; neither sees the other's exams, reports, shares or images", async () => {
  const fa = await fullFlow(w, A, { hh: "09" }); const fd = await fullFlow(w, D, { hh: "09" });
  await w.app.releaseReport(fa.rad, fa.reportId); await w.app.releaseReport(fd.rad, fd.reportId);
  const exA = await w.app.listExams(who.radiologist(A.orgId)); const exD = await w.app.listExams(who.radiologist(D.orgId));
  const idsA = JSON.stringify(exA), idsD = JSON.stringify(exD);
  assert.ok(idsA.includes(fa.examId) && !idsA.includes(fd.examId), "the independent centre lists only its own exam");
  assert.ok(idsD.includes(fd.examId) && !idsD.includes(fa.examId), "the department lists only its own exam");
  // a radiologist of the other organisation reads, shares and views nothing of this report
  await assert.rejects(w.app.getReport(who.radiologist(D.orgId), fa.reportId));
  await assert.rejects(w.app.createShare(who.radiologist(D.orgId), fa.reportId, { audience: "PATIENT", basis: "PATIENT_REQUEST", consentBy: "p" }));
  await assert.rejects(w.app.issueImageAccess(who.radiologist(D.orgId), fa.examId));
  // a patient of the other organisation cannot open or share this report
  await assert.rejects(w.app.patientShare(who.patient(D.orgId, A.patientKey), fa.reportId, { audience: "THIRD_PARTY" }));
});

test("2. a machine breaks down: the affected booking is listed, reception cannot declare it, the booking is moved to a second machine once (a retry creates nothing new), the payment follows, the broken machine takes no new booking until it is closed", async () => {
  const adm = who.admin(A.orgId), rec = who.reception(A.orgId);
  const ct2 = `${A.orgId}_usm2`; // walk-in ultrasound: no referral needed, two machines
  await w.app.setConfig(who.kiorly(A.orgId), "walk_in_modalities", ["US"], "walk-in");
  await w.app.addEquipment(adm, { id: ct2, branchId: A.branchId, name: "US 2", modalities: ["US"] });
  const t = slot("14");
  const bk = await w.app.createBooking(rec, { serviceId: A.usService, patientKey: A.patientKey, equipmentId: A.us, ...t });
  await w.app.bookingEvent(rec, bk.bookingId, "confirm", `c:${bk.bookingId}`);
  await rejectsCode(w.app.openEquipmentDowntime(rec, A.us, { reason: "tube failure" }), "FORBIDDEN");
  const down = await w.app.openEquipmentDowntime(adm, A.us, { reason: "tube failure" });
  assert.equal(down.planned, false);
  assert.ok(down.affectedBookings.includes(bk.bookingId), "the booking is listed as affected");
  await assert.rejects(w.app.createBooking(rec, { serviceId: A.usService, patientKey: A.patientKey, equipmentId: A.us, ...slot("16") }), "no new booking on a machine that is down");
  // safe reassignment to the second machine at the same time
  const newId = `${bk.bookingId}-moved`; const key = `resched:${bk.bookingId}`;
  const moved = await w.app.reschedule(rec, bk.bookingId, { newBookingId: newId, equipmentId: ct2, ...t }, key);
  assert.equal(moved.newBookingId, newId);
  await w.app.reschedule(rec, bk.bookingId, { newBookingId: newId, equipmentId: ct2, ...t }, key); // a double click or a retried request
  const rows = (await w.db.system(async (c) => (await c.query("select id, state from bookings where patient_key=$1 and (id=$2 or id=$3)", [A.patientKey, bk.bookingId, newId])).rows)) as Array<{ id: string; state: string }>;
  assert.equal(rows.length, 2, "exactly the old and the new booking");
  assert.equal(rows.find((r) => r.id === bk.bookingId)!.state, "RESCHEDULED");
  const slotsNow = (await w.db.system(async (c) => (await c.query("select booking_id, equipment_id, active from equipment_slots where booking_id in ($1,$2)", [bk.bookingId, newId])).rows)) as Array<{ booking_id: string; equipment_id: string; active: boolean }>;
  assert.deepEqual(slotsNow.filter((s) => s.active).map((s) => [s.booking_id, s.equipment_id]), [[newId, ct2]], "the old slot is freed, the new one is on the second machine");
  const pay = (await w.db.system(async (c) => (await c.query("select booking_id from payments where booking_id in ($1,$2)", [bk.bookingId, newId])).rows)) as Array<{ booking_id: string }>;
  assert.deepEqual(pay.map((p) => p.booking_id), [newId], "the payment follows the appointment, none is orphaned or duplicated");
  const closed = await w.app.closeEquipmentDowntime(adm, down.downtimeId); assert.equal(closed.status, "IN_SERVICE");
  await w.app.createBooking(rec, { serviceId: A.usService, patientKey: A.patientKey, equipmentId: A.us, ...slot("16") });
  assert.ok((await audits(A.orgId, "EQUIPMENT_BREAKDOWN")).length >= 1 && (await audits(A.orgId, "BOOKING_RESCHEDULED")).length === 1, "breakdown and one reschedule are on the audit trail");
});

test("3. an amendment is drafted while a referrer and a patient hold links: until the amendment is released everyone keeps the released version; afterwards every link and the patient app serve the amended version, once", async () => {
  const f = await fullFlow(w, A, { hh: "11" });
  await w.app.releaseReport(f.rad, f.reportId);
  const pt = who.patient(A.orgId, A.patientKey);
  const refShare = await w.app.createShare(f.rad, f.reportId, { audience: "REFERRER", basis: "REFERRING_CLINICIAN_OF_RECORD", consentBy: "dr-ref", expiresInHours: 48 });
  const patShare = await w.app.patientShare(pt, f.reportId, { audience: "THIRD_PARTY", expiresInHours: 48 });
  const doc = async (token: string) => JSON.parse((await w.app.openShare(token, "json")).body.toString()).document as { versionNo: number; findings: string; state: string };
  assert.equal((await doc(refShare.token)).versionNo, 1);
  // the radiologist opens an amendment: a draft exists, nothing is released yet
  const am = await w.app.amendReport(f.rad, f.reportId, "AMENDMENT", "laterality corrected after review");
  assert.equal(am.versionNo, 2);
  assert.equal((await doc(refShare.token)).versionNo, 1, "the referrer still reads the released version while the amendment is a draft");
  assert.equal((await doc(patShare.token)).versionNo, 1);
  const pdoc = await w.app.patientReport(pt, f.reportId);
  assert.ok(pdoc, "the patient can still open the released report while an amendment is being drafted");
  await w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "synthetic", findings: "left-sided finding corrected (synthetic)", impression: "corrected (synthetic)" });
  await w.app.signReport(f.rad, f.reportId);
  assert.equal((await doc(refShare.token)).versionNo, 1, "signed but not released is not authorised for recipients");
  await w.app.releaseReport(f.rad, f.reportId);
  const again = await w.app.releaseReport(f.rad, f.reportId) as { replayed?: boolean };
  assert.equal(again.replayed, true, "a repeated release is a replay");
  // every recipient is now on the latest authorised revision
  for (const tok of [refShare.token, patShare.token]) { const d = await doc(tok); assert.equal(d.versionNo, 2); assert.match(d.findings, /corrected/); assert.equal(d.state, "RELEASED"); }
  const list = await w.app.patientReports(pt); assert.deepEqual(list.filter((r) => r.reportId === f.reportId).map((r) => r.versionNo), [2]);
  assert.match((await w.app.patientReport(pt, f.reportId) as any).document?.findings ?? JSON.stringify(await w.app.patientReport(pt, f.reportId)), /corrected/);
  const full = await w.app.getReport(f.rad, f.reportId);
  assert.deepEqual(full.versions.map((v) => [v.versionNo, v.state]), [[1, "SUPERSEDED"], [2, "RELEASED"]]);
  assert.match(full.versions[0]!.content.findings, /no acute abnormality/, "the original wording is kept as history");
  assert.equal(await eventsOf(A.orgId, "RadiologyReportAmended") >= 1, true);
  const amendedBefore = await eventsOf(A.orgId, "RadiologyReportAmended");
  await w.app.releaseReport(f.rad, f.reportId);
  assert.equal(await eventsOf(A.orgId, "RadiologyReportAmended"), amendedBefore, "no second amendment event");
  // the access trail names the version that each opening served
  const opened = await audits(A.orgId, "SHARE_OPENED");
  assert.ok(opened.length >= 4);
  // expiry and revocation: the referrer link expires, the patient link is revoked by the patient; both look the same as an unknown link
  w.clock.t += 49 * 3600_000;
  await rejectsCode(w.app.openShare(refShare.token), "NOT_FOUND");
  const fresh = await w.app.patientShare(pt, f.reportId, { audience: "REFERRER", expiresInHours: 24 });
  assert.equal((await doc(fresh.token)).versionNo, 2);
  await w.app.revokeShare(pt, fresh.shareId);
  await rejectsCode(w.app.openShare(fresh.token), "NOT_FOUND");
  await assert.rejects(w.app.revokeShare(who.patient(A.orgId, "someone-else"), fresh.shareId), "another patient cannot revoke it");
});

test("4. image access is short-lived and bound to one study and one user; reception and another organisation get none", async () => {
  const f = await fullFlow(w, A, { hh: "12" });
  const acc = await w.app.issueImageAccess(f.rad, f.examId);
  assert.equal(acc.expiresInSeconds, 300);
  assert.equal(w.app.checkImageAccess(acc.token, f.studyUid, f.rad.userId), true);
  assert.equal(w.app.checkImageAccess(acc.token, "1.2.other", f.rad.userId), false, "another study");
  assert.equal(w.app.checkImageAccess(acc.token, f.studyUid, "someone-else"), false, "another user");
  await rejectsCode(w.app.issueImageAccess(who.reception(A.orgId), f.examId), "FORBIDDEN");
  await assert.rejects(w.app.issueImageAccess(who.radiologist(D.orgId), f.examId));
  w.clock.t += 6 * 60_000;
  assert.equal(w.app.checkImageAccess(acc.token, f.studyUid, f.rad.userId), false, "expired after five minutes");
  assert.equal((await audits(A.orgId, "IMAGE_ACCESS_ISSUED")).length >= 1, true);
});
