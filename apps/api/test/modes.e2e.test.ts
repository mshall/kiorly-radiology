import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, who, slot, rejectsCode } from "./helpers.ts";
import type { World } from "./helpers.ts";

let w: World;
before(async () => { w = await createWorld(); });
after(async () => { await w.close(); });

const MODES = [
  { structure: "INDEPENDENT_ORGANIZATION", connected: false, name: "1 standalone, disconnected" },
  { structure: "INDEPENDENT_ORGANIZATION", connected: true, name: "2 standalone, connected" },
  { structure: "INTEGRATED_DEPARTMENT", connected: false, name: "3 integrated department, disconnected" },
  { structure: "INTEGRATED_DEPARTMENT", connected: true, name: "4 integrated department, connected" },
] as const;

for (const m of MODES) {
  test(`mode ${m.name}: full clinical flow, one engine, same outcome`, async () => {
    const s = await buildSite(w, { structure: m.structure, connected: m.connected, label: `m${m.name[0]}` });
    // the patient linked their Kiorex account (Passport scan); only then can a Kiorex reader match the release, so only then is it queued (src/outbox.ts)
    await w.db.system((c) => c.query("update patients set kiorex_passport_ref=$2 where org_id=$1", [s.orgId, `kxp_${s.orgId}`]));
    const f = await fullFlow(w, s);

    // operating mode resolved by the framework
    const mode = await w.app.operatingMode(who.reception(s.orgId), { branchId: s.branchId, departmentId: s.deptId, serviceId: s.ctService });
    assert.equal(mode.mode.verticalAvailable, true);
    assert.equal(mode.mode.hardKiorexDependency, false);
    assert.equal(mode.mode.marketplaceActive, m.connected);
    assert.equal(mode.mode.patientRegistry, m.structure === "INTEGRATED_DEPARTMENT" ? "HOST_ORGANIZATION_SHARED" : "OWN");

    // release, referring clinician notified, patient access
    const rel = await w.app.releaseReport(f.rad, f.reportId);
    assert.equal(rel.state, "RELEASED"); assert.equal(rel.referrerNotified, true);
    assert.ok(w.notify.sent.some((n) => n.key.startsWith(`report-released:${f.reportId}`) && n.to === "dr-ref"));
    const mine = await w.app.patientReports(who.patient(s.orgId, s.patientKey));
    assert.equal(mine.length, 1); assert.equal(mine[0]!.reportId, f.reportId);

    // images: study-scoped, short-lived token
    const tok = await w.app.issueImageAccess(f.rad, f.examId);
    assert.equal(w.app.checkImageAccess(tok.token, f.studyUid, f.rad.userId), true);
    assert.equal(w.app.checkImageAccess(tok.token, "9.9.9", f.rad.userId), false);
    assert.equal(w.app.checkImageAccess(tok.token, f.studyUid, "someone-else"), false);

    // referral fully fulfilled, events routed by connectivity
    const events = await w.db.system(async (c) => (await c.query("select event->>'name' name, status, last_error from outbox where org_id=$1 order by id", [s.orgId])).rows);
    const names = events.map((e) => e.name);
    for (const n of ["RadiologyAppointmentBooked", "RadiologyPatientCheckedIn", "RadiologyExaminationStarted", "RadiologyExaminationCompleted", "ImagingStudyReceived", "ImagingQualityCheckCompleted", "RadiologyReportSigned", "RadiologyReportReleased", "RadiologyReferralVerified"]) assert.ok(names.includes(n), `missing event ${n}`);
    assert.ok(events.every((e) => (m.connected ? true : e.status === "SENT" && e.last_error === "LOCAL_ONLY")), "disconnected orgs never queue for Kiorex");
    assert.equal(events.some((e) => e.status === "PENDING"), m.connected);
    if (m.connected) assert.deepEqual(events.filter((e) => e.status === "PENDING").map((e) => e.name), ["RadiologyReportReleased"], "connected: only the types the Kiorex receiver accepts are queued");
    const refState = await w.db.system(async (c) => (await c.query("select state from referrals where id=$1", [f.refId])).rows[0].state);
    assert.equal(refState, "FULFILLED");
  });
}

test("walk-in without referral is refused unless country policy lists the modality; then it works end to end", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "walk" });
  const recep = who.reception(s.orgId), rad = who.radiologist(s.orgId), tech = who.tech(s.orgId);
  await rejectsCode(w.app.createBooking(recep, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("10") }), "REFERRAL_REQUIRED");
  await rejectsCode(w.app.setConfig(who.admin(s.orgId), "walk_in_modalities", ["US"], "x"), "FORBIDDEN"); // an organisation cannot widen country policy
  await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US"], "country policy (synthetic)");
  const bk = await w.app.createBooking(recep, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("10") });
  await w.app.bookingEvent(recep, bk.bookingId, "confirm", "c"); await w.app.bookingEvent(recep, bk.bookingId, "check_in", "ci");
  const ex = await w.app.createExam(recep, bk.bookingId);
  await w.app.confirmIdentity(recep, ex.examId, `ok:${s.patientKey}`);
  await w.app.screen(rad, ex.examId, {}, { decision: "CLEARED", reason: "ultrasound, no contrast, reviewed" });
  await w.app.scheduleOnEquipment(tech, ex.examId, s.us);
  assert.equal((await w.app.startExam(tech, ex.examId)).state, "IN_PROGRESS");
  // a CT walk-in is still refused
  await rejectsCode(w.app.createBooking(recep, { serviceId: s.ctService, patientKey: s.patientKey, equipmentId: s.ct, ...slot("11") }), "REFERRAL_REQUIRED");
});

test("hospital activates several departments under one organisation and connects them selectively", async () => {
  const s = await buildSite(w, { structure: "INTEGRATED_DEPARTMENT", connected: true, label: "hosp" });
  const adm = who.admin(s.orgId);
  // second radiology-type department (ultrasound) in the same organisation, connectivity left OFF for it
  await w.app.addDepartment(adm, { id: `${s.orgId}_d2`, branchId: s.branchId, type: "ultrasound", name: "Ultrasound" });
  await w.app.addService(adm, { id: `${s.orgId}_us2`, departmentId: `${s.orgId}_d2`, modality: "US", code: "US-OB", nameEn: "Obstetric US", priceMinor: 30000 });
  const on = await w.app.operatingMode(who.reception(s.orgId), { branchId: s.branchId, departmentId: s.deptId, serviceId: s.usService });
  const off = await w.app.operatingMode(who.reception(s.orgId), { branchId: s.branchId, departmentId: `${s.orgId}_d2`, serviceId: `${s.orgId}_us2` });
  assert.equal(on.mode.marketplaceActive, true); assert.equal(off.mode.marketplaceActive, false);
  assert.ok(off.mode.effectiveCapabilities.includes("appointment-scheduling"), "internal capabilities stay on without Kiorex");
  assert.ok(off.marketplace.reasons.includes("DEPARTMENT_SWITCH_OFF"));
});

test("unsupported department type and unentitled organisation are refused", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ent" });
  await rejectsCode(w.app.addDepartment(who.admin(s.orgId), { id: "x", branchId: s.branchId, type: "dentistry", name: "x" }), "UNSUPPORTED_DEPARTMENT_TYPE");
  const id = `noent_${Date.now()}`;
  await w.app.provisionOrganization(who.kiorly(id), { id, name: id, orgCode: "NOE", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED" });
  await w.app.addBranch(who.admin(id), { id: `${id}b`, name: "b" }); await w.app.addDepartment(who.admin(id), { id: `${id}d`, branchId: `${id}b`, type: "radiology", name: "d" });
  const m = await w.app.operatingMode(who.reception(id), { branchId: `${id}b`, departmentId: `${id}d` });
  assert.equal(m.mode.verticalAvailable, false); assert.ok(m.mode.unavailableReasons.includes("NOT_ENTITLED")); assert.ok(!m.mode.unavailableReasons.includes("VERTICAL_FLAG_OFF"), "GA: the master switch is ON by default; the entitlement still decides");
});
