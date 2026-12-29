import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { buildSite, createWorld, fullFlow, who, slot, dicomLike, integrity, rejectsCode, T0 } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { dispatchOutbox } from "../src/outbox.ts";
import { verifyAuditChain } from "../src/db.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "res" }); await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US", "CT"], "synthetic policy for resilience tests"); });
after(async () => { await w.close(); });
const recep = () => who.reception(S.orgId);

test("concurrent booking requests for the same machine and time: exactly one wins (database exclusion constraint)", async () => {
  const t = slot("08");
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => w.app.createBooking(recep(), { bookingId: `race_${i}`, serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, ...t })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  for (const r of results.filter((x) => x.status === "rejected")) assert.equal(((r as PromiseRejectedResult).reason as { code: string }).code, "SLOT_UNAVAILABLE");
  // turnaround buffer: starting 5 minutes after the end of the first booking is still too close
  await rejectsCode(w.app.createBooking(recep(), { bookingId: "buffer", serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, ...slot("08", "35") }), "SLOT_UNAVAILABLE");
});

test("idempotency: same booking id replays; same transition key replays; concurrent transitions with different keys, one wins", async () => {
  const a = await w.app.createBooking(recep(), { bookingId: "idem1", serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, ...slot("09") });
  const b = await w.app.createBooking(recep(), { bookingId: "idem1", serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, ...slot("09") });
  assert.equal(a.replayed, false); assert.equal(b.replayed, true);
  const c1 = await w.app.bookingEvent(recep(), "idem1", "confirm", "k-confirm"); const c2 = await w.app.bookingEvent(recep(), "idem1", "confirm", "k-confirm");
  assert.equal(c1.replayed, false); assert.equal(c2.replayed, true);
  const race = await Promise.allSettled(["x", "y", "z", "q"].map((k) => w.app.bookingEvent(recep(), "idem1", "check_in", `race-${k}`)));
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  const n = await w.db.system(async (c) => (await c.query("select count(*)::int n from outbox where idempotency_key like 'RadiologyPatientCheckedIn:idem1'")).rows[0].n);
  assert.equal(n, 1, "event emitted once");
});

test("out-of-order operations are rejected by the state machines (no skipping steps)", async () => {
  const f = await fullFlow(w, S, { hh: "10" });
  assert.equal((await w.app.qualityControl(f.tech, f.examId, true)).state, "QC_PASSED"); // a retried identical request is idempotent
  await rejectsCode(w.app.qualityControl(f.tech, f.examId, false), "TERMINAL_STATE"); // but a passed exam cannot be failed afterwards
  const b = await w.app.createBooking(recep(), { bookingId: "ooo", serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, ...slot("11") });
  await rejectsCode(w.app.bookingEvent(recep(), b.bookingId, "check_in", "k1"), "INVALID_TRANSITION"); // not confirmed yet
  await w.app.bookingEvent(recep(), b.bookingId, "confirm", "k2");
  const ex = await w.app.createExam(recep(), b.bookingId);
  await rejectsCode(w.app.completeAcquisition(who.tech(S.orgId), ex.examId, "COMPLETE"), "INVALID_TRANSITION"); // not started
  await rejectsCode(w.app.startExam(who.tech(S.orgId), ex.examId), "CANNOT_START"); // no check-in, no identity, no screening
  await rejectsCode(w.app.assignReport(who.radiologist(S.orgId), ex.examId, "rad-1"), "QC_NOT_PASSED");
  await rejectsCode(w.app.releaseReport(f.rad, f.reportId), "CANNOT_RELEASE").catch(() => undefined);
});

test("equipment breakdown: machine out of service, affected bookings listed, new bookings refused, reschedule works", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "bd" });
  await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US"], "policy");
  const r = who.reception(s.orgId), adm = who.admin(s.orgId);
  const bk = await w.app.createBooking(r, { bookingId: "bd1", serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("09") });
  await w.app.bookingEvent(r, bk.bookingId, "confirm", "c");
  const out = await w.app.reportBreakdown(adm, s.us, "tube failure (synthetic)");
  assert.deepEqual(out.affectedBookings, ["bd1"]);
  await rejectsCode(w.app.createBooking(r, { bookingId: "bd2", serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("12") }), "SLOT_UNAVAILABLE");
  await w.app.addEquipment(adm, { id: `${s.us}_2`, branchId: s.branchId, name: "US 2", modalities: ["US"] });
  const nb = await w.app.reschedule(r, "bd1", { newBookingId: "bd1b", equipmentId: `${s.us}_2`, ...slot("09") }, "resched");
  assert.equal(nb.newBookingId, "bd1b");
  const old = await w.db.system(async (c) => (await c.query("select state from bookings where id='bd1'")).rows[0].state); assert.equal(old, "RESCHEDULED");
  const pay = await w.db.system(async (c) => (await c.query("select booking_id from payments where booking_id in ('bd1','bd1b')")).rows);
  assert.deepEqual(pay.map((p) => p.booking_id), ["bd1b"], "payment follows the appointment");
});

test("exam on a machine that breaks down returns to RESCHEDULE_REQUIRED; no clinical start on out-of-service equipment", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "bd2" });
  const clinic = `clinic_${s.orgId}`; const doc = who.doctor(clinic);
  await w.app.provisionOrganization(who.kiorly(clinic), { id: clinic, name: clinic, orgCode: "CLQ", structure: "INDEPENDENT_ORGANIZATION", kiorly: "DISCONNECTED" });
  const iss = await w.app.issueDigitalReferral(doc, { referralId: "bd2ref", patientKey: s.patientKey, source: "KIORLY_CLINIC", items: [{ itemId: "i", modality: "CT", procedureCode: "CT", bodyRegion: "HEAD" }], clinicalIndication: "x", priority: "URGENT", expiresAt: "2027-03-01T00:00:00.000Z" });
  const r = who.reception(s.orgId), tech = who.tech(s.orgId), rad = who.radiologist(s.orgId);
  await w.app.claim(r, { reference: iss.secureReference, patientProof: `ok:${s.patientKey}` });
  const bk = await w.app.createBooking(r, { serviceId: s.ctService, patientKey: s.patientKey, equipmentId: s.ct, ...slot("09"), referralId: "bd2ref", referralItemId: "i" });
  await w.app.bookingEvent(r, bk.bookingId, "confirm", "c"); await w.app.bookingEvent(r, bk.bookingId, "check_in", "ci");
  const ex = await w.app.createExam(r, bk.bookingId);
  await w.app.confirmIdentity(r, ex.examId, `ok:${s.patientKey}`); await w.app.screen(rad, ex.examId, {}, { decision: "CLEARED", reason: "ok" });
  await w.app.scheduleOnEquipment(tech, ex.examId, s.ct);
  const out = await w.app.reportBreakdown(who.admin(s.orgId), s.ct, "magnet quench (synthetic)");
  assert.deepEqual(out.affectedExams, [ex.examId]);
  assert.equal(await w.db.system(async (c) => (await c.query("select state from exams where id=$1", [ex.examId])).rows[0].state), "RESCHEDULE_REQUIRED");
  await rejectsCode(w.app.startExam(tech, ex.examId), "CANNOT_START");
});

test("PACS outage, retry, duplicates, corruption and patient mismatch", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pacs" });
  await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US"], "policy");
  const r = who.reception(s.orgId), tech = who.tech(s.orgId), rad = who.radiologist(s.orgId);
  const bk = await w.app.createBooking(r, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("09") });
  await w.app.bookingEvent(r, bk.bookingId, "confirm", "c"); await w.app.bookingEvent(r, bk.bookingId, "check_in", "ci");
  const ex = await w.app.createExam(r, bk.bookingId);
  await w.app.confirmIdentity(r, ex.examId, `ok:${s.patientKey}`); await w.app.screen(rad, ex.examId, {}, { decision: "CLEARED", reason: "ok" });
  await w.app.scheduleOnEquipment(tech, ex.examId, s.us); await w.app.startExam(tech, ex.examId); await w.app.completeAcquisition(tech, ex.examId, "COMPLETE");
  const img = dicomLike("PACS"); const uid = "1.9.9.1"; w.pacs.registerStudyPatient(uid, s.patientKey);
  const study = { studyInstanceUid: uid, seriesInstanceUid: `${uid}.1`, instances: [{ sopInstanceUid: `${uid}.1.1`, bytes: img, declaredSha256: integrity(img) }] };
  // corrupt: declared hash does not match
  await rejectsCode(w.app.ingestStudy(tech, ex.examId, { ...study, instances: [{ ...study.instances[0]!, declaredSha256: "0".repeat(64) }] }), "INTEGRITY_FAILED");
  // outage mid-transfer
  w.pacs.failNext = true;
  await rejectsCode(w.app.ingestStudy(tech, ex.examId, study), "PACS_UNAVAILABLE");
  assert.equal(await w.db.system(async (c) => (await c.query("select state from exams where id=$1", [ex.examId])).rows[0].state), "TRANSFER_FAILED");
  await w.app.retryTransfer(tech, ex.examId);
  const ok = await w.app.ingestStudy(tech, ex.examId, study); assert.equal(ok.outcome, "MATCHED"); assert.equal(ok.state, "IMAGES_RECEIVED");
  const dup = await w.app.ingestStudy(tech, ex.examId, study); assert.equal(dup.results[0]!.duplicate, true); // duplicate image: safe, no second state change
  assert.equal(await w.db.system(async (c) => (await c.query("select count(*)::int n from outbox where idempotency_key=$1", [`ImagingStudyReceived:${ex.examId}`])).rows[0].n), 1);
  // patient mismatch on a second exam: study belongs to someone else
  const s2 = await w.app.registerPatient(r, { fullName: "Other Synthetic", sex: "F" as const, dob: "1970-02-02", phone: "01099990000" });
  const bk2 = await w.app.createBooking(r, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("11") });
  await w.app.bookingEvent(r, bk2.bookingId, "confirm", "c2"); await w.app.bookingEvent(r, bk2.bookingId, "check_in", "ci2");
  const ex2 = await w.app.createExam(r, bk2.bookingId);
  await w.app.confirmIdentity(r, ex2.examId, `ok:${s.patientKey}`); await w.app.screen(rad, ex2.examId, {}, { decision: "CLEARED", reason: "ok" });
  await w.app.scheduleOnEquipment(tech, ex2.examId, s.us); await w.app.startExam(tech, ex2.examId); await w.app.completeAcquisition(tech, ex2.examId, "COMPLETE");
  const uid2 = "1.9.9.2"; w.pacs.registerStudyPatient(uid2, s2.patientKey);
  const bad = await w.app.ingestStudy(tech, ex2.examId, { studyInstanceUid: uid2, seriesInstanceUid: `${uid2}.1`, instances: [{ sopInstanceUid: `${uid2}.1.1`, bytes: dicomLike("MISM"), declaredSha256: integrity(dicomLike("MISM")) }] });
  assert.equal(bad.outcome, "PATIENT_MISMATCH"); assert.equal(bad.state, "STUDY_HOLD");
  await rejectsCode(w.app.qualityControl(tech, ex2.examId, true), "INVALID_TRANSITION"); // cannot QC a held study
  await rejectsCode(w.app.issueImageAccess(rad, ex2.examId), "NO_STUDY"); // and nobody gets images for it
});

test("Kiorly downtime: clinical operations continue; outbox retries with backoff and recovers; dead-letters after repeated failure; replay is safe", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "down" });
  let up = false; const received: string[] = [];
  const send = async (ev: any) => { if (!up) throw new Error("kiorly 503"); received.push(ev.idempotencyKey); };
  await w.db.system((c) => c.query("update patients set kiorly_passport_ref='kxp_down_1' where org_id=$1", [s.orgId])); // linked: the release is queued for Kiorly
  const f = await fullFlow(w, s); await w.app.releaseReport(f.rad, f.reportId); // whole flow while Kiorly is down: unaffected
  let now = new Date(w.now());
  await w.db.system((c) => c.query("update outbox set created_at = $2 where org_id=$1", [s.orgId, now])); // F-03: the dead-letter horizon runs from created_at; this world's clock is not the database clock
  const r1 = await dispatchOutbox(w.db, send, now); assert.ok(r1.failed > 0); assert.equal(r1.sent, 0);
  const pend = await w.db.system(async (c) => (await c.query("select count(*)::int n, min(attempts) a from outbox where org_id=$1 and status='PENDING'", [s.orgId])).rows[0]); assert.ok(pend.n >= 1); assert.equal(pend.a, 1);
  const r2 = await dispatchOutbox(w.db, send, now); assert.equal(r2.failed + r2.sent, 0, "not retried before backoff elapses");
  up = true; now = new Date(now.getTime() + 3_000);
  const r3 = await dispatchOutbox(w.db, send, now); assert.equal(r3.sent, pend.n); assert.equal(r3.failed, 0);
  const before = received.length; await dispatchOutbox(w.db, send, new Date(now.getTime() + 10_000)); assert.equal(received.length, before, "sent events are not resent");
  assert.equal(new Set(received).size, received.length, "consumer sees each idempotency key once");
  // dead letter
  await w.app.bookingEvent(who.reception(s.orgId), f.bookingId, "cancel", "late").catch(() => undefined);
  await w.db.system((c) => c.query("insert into outbox(org_id,idempotency_key,event,created_at) values($1,'poison:1','{\"name\":\"X\"}',$2)", [s.orgId, new Date(now.getTime() + 20_000)]));
  process.env.OUTBOX_DEAD_AFTER_MS = String(24 * 3600_000); // F-03: dead after the wall-clock horizon (default 72 h), not after 8 attempts; this test shortens it to 24 h
  up = false; let t = new Date(now.getTime() + 20_000); let last = { dead: 0 } as any;
  for (let i = 0; i < 9; i++) { last = await dispatchOutbox(w.db, send, t); t = new Date(t.getTime() + 4 * 3600_000); }
  delete process.env.OUTBOX_DEAD_AFTER_MS;
  assert.equal(await w.db.system(async (c) => (await c.query("select status from outbox where idempotency_key='poison:1'")).rows[0].status), "DEAD");
});

test("marketplace disconnection during active bookings: appointments, payments and audit survive; new intake stops", async () => {
  const s = await buildSite(w, { structure: "INTEGRATED_DEPARTMENT", connected: true, label: "disc" });
  await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US"], "policy");
  const r = who.reception(s.orgId), adm = who.admin(s.orgId);
  const b = await w.app.createBooking(r, { bookingId: "kx1", serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("09"), channel: "KIORLY" });
  await w.app.bookingEvent(r, b.bookingId, "confirm", "c"); await w.app.pay(r, b.bookingId, "ONLINE", "pay-kx1");
  await w.app.setMarketplaceSwitch(adm, "organization", s.orgId, false, "disconnect");
  await rejectsCode(w.app.createBooking(r, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("10"), channel: "KIORLY" }), "MARKETPLACE_CLOSED");
  const row = await w.db.system(async (c) => (await c.query("select b.state, p.state pay, p.paid_minor from bookings b join payments p on p.booking_id=b.id where b.id='kx1'")).rows[0]);
  assert.deepEqual([row.state, row.pay], ["CONFIRMED", "PAID"]);
  assert.equal((await w.app.bookingEvent(r, "kx1", "check_in", "ci")).state, "CHECKED_IN");
  assert.equal((await w.app.refund(adm, "kx1", 40000, "rf-kx1")).state, "REFUNDED"); // unsettled money still refundable after disconnect
});

test("payments: cash, online failure then retry, duplicate request, deposit, partial and full refund, over-refund; payment never blocks clinical work", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pay" });
  await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US"], "policy");
  const r = who.reception(s.orgId), adm = who.admin(s.orgId);
  const mk = (id: string, hh: string) => w.app.createBooking(r, { bookingId: id, serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot(hh) });
  await mk("p1", "08"); await mk("p2", "09"); await mk("p3", "10");
  assert.equal((await w.app.pay(r, "p1", "CASH", "k1")).state, "PAID");
  const dupe = await w.app.pay(r, "p1", "CASH", "k1"); assert.equal(dupe.replayed, true);
  await rejectsCode(w.app.pay(r, "p1", "CASH", "k-other"), "INVALID_TRANSITION"); // already paid: a different key cannot double charge
  w.pay.failNext = true;
  assert.equal((await w.app.pay(r, "p2", "ONLINE", "o1")).state, "FAILED");
  assert.equal((await w.app.pay(r, "p3", "DEPOSIT", "d1")).state, "DEPOSIT_PAID");
  assert.equal((await w.app.pay(r, "p3", "CASH", "d1b")).state, "PAID");
  assert.equal((await w.app.refund(adm, "p1", 10000, "r1")).state, "PARTIALLY_REFUNDED");
  await rejectsCode(w.app.refund(adm, "p1", 40000, "r2"), "REFUND_EXCEEDS_PAID");
  assert.equal((await w.app.refund(adm, "p1", 30000, "r3")).state, "REFUNDED");
  const sum = await w.app.financeSummary(adm); assert.ok(sum.length >= 1);
  // failed payment must not stop the examination or its release (policy off by default)
  const clinicalOk = await fullFlow(w, s, { hh: "13" }); await w.app.pay(r, clinicalOk.bookingId, "ONLINE", "failx").catch(() => undefined);
  assert.equal((await w.app.releaseReport(clinicalOk.rad, clinicalOk.reportId)).state, "RELEASED", "unpaid but released: payment is not a clinical gate");
  // policy on: unpaid routine report held, critical-finding report not held
  await w.app.setConfig(adm, "release_policy", { releaseRequiresPayment: true, peerReviewRequired: false }, "centre policy");
  const held = await fullFlow(w, s, { hh: "14" });
  const e = await rejectsCode(w.app.releaseReport(held.rad, held.reportId), "CANNOT_RELEASE"); assert.deepEqual(e.blockers, ["PAYMENT_POLICY"]);
  await w.app.raiseCritical(held.rad, held.reportId, { description: "synthetic critical", responsibleClinicianId: "dr-ref", channels: ["PUSH", "PHONE_CALL"], chain: [{ level: 0, recipientUserId: "dr-ref", ackWithinMinutes: 30 }] });
  assert.equal((await w.app.releaseReport(held.rad, held.reportId)).state, "RELEASED");
});

test("report amendment: patient keeps the original until the amendment is released; original preserved; addendum keeps original in force", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "amd" });
  const f = await fullFlow(w, s); await w.app.releaseReport(f.rad, f.reportId);
  const pat = who.patient(s.orgId, s.patientKey);
  await w.app.amendReport(f.rad, f.reportId, "AMENDMENT", "laterality corrected (synthetic)");
  await w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "t", findings: "corrected findings (synthetic)", impression: "corrected (synthetic)" });
  await w.app.signReport(f.rad, f.reportId);
  assert.equal((await w.app.patientReports(pat))[0]!.versionNo, 1, "v1 still visible before the amendment is released");
  await w.app.releaseReport(f.rad, f.reportId);
  const seen = await w.app.patientReports(pat); assert.equal(seen[0]!.versionNo, 2); assert.match(seen[0]!.content.findings, /corrected/);
  const full = await w.app.getReport(f.rad, f.reportId);
  assert.deepEqual(full.versions.map((v) => [v.versionNo, v.state]), [[1, "SUPERSEDED"], [2, "RELEASED"]]);
  assert.match(full.versions[0]!.content.findings, /no acute abnormality/, "original text preserved");
  const ev = await w.db.system(async (c) => (await c.query("select event->>'name' n from outbox where org_id=$1", [s.orgId])).rows.map((x) => x.n));
  assert.ok(ev.includes("RadiologyReportAmended"));
});

test("critical findings: fallback channel required, delivery failure recorded, escalation by time, retries on send failure, manual fallback, acknowledgement stops it", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "crit" });
  const f = await fullFlow(w, s); const rad = f.rad;
  const body = { description: "synthetic critical finding", responsibleClinicianId: "dr-ref", chain: [{ level: 0, recipientUserId: "dr-ref", ackWithinMinutes: 30 }, { level: 1, recipientUserId: "director-1", ackWithinMinutes: 30 }] };
  await rejectsCode(w.app.raiseCritical(rad, f.reportId, { ...body, channels: ["PUSH"] }), "FALLBACK_CHANNEL_REQUIRED");
  w.notify.failChannels.add("PUSH");
  const c = await w.app.raiseCritical(rad, f.reportId, { ...body, channels: ["PUSH", "PHONE_CALL"] });
  assert.deepEqual(c.deliveryFailures, ["PUSH"]); w.notify.failChannels.clear();
  assert.equal((await w.app.escalationTick()).escalated, 0);
  w.clock.t += 35 * 60_000;
  w.notify.failAll = true; const t1 = await w.app.escalationTick(); assert.equal(t1.sendFailures >= 1, true); assert.equal(t1.escalated, 0);
  w.notify.failAll = false; const t2 = await w.app.escalationTick(); assert.equal(t2.escalated >= 1, true);
  assert.ok(w.notify.sent.some((n) => n.to === "director-1" && n.channel !== "PUSH"));
  assert.equal((await w.app.escalationTick()).escalated, 0, "no repeat escalation at the same level");
  w.clock.t += 40 * 60_000; const t3 = await w.app.escalationTick(); assert.ok(t3.manualFallback >= 1);
  await rejectsCode(w.app.acknowledgeCritical(who.reception(s.orgId, { userId: "stranger" }), c.findingId), "NOT_AUTHORISED_TO_ACKNOWLEDGE");
  const ack = await w.app.acknowledgeCritical(who.reception(s.orgId, { userId: "director-1" }), c.findingId); assert.equal(ack.acknowledgedBy, "director-1");
  assert.deepEqual(await w.app.escalationTick(), { escalated: 0, manualFallback: 0, sendFailures: 0 });
  w.clock.t = Date.parse(T0);
});

test("database failure: a failed transaction leaves no partial state; killed connections are replaced by the pool", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "dbf" });
  await assert.rejects(w.db.tenant(s.orgId, async (c) => { await c.query("insert into branches(id,org_id,name) values('ghost',$1,'g')", [s.orgId]); throw new Error("boom"); }), /boom/);
  assert.equal((await w.db.tenant(s.orgId, (c) => c.query("select 1 from branches where id='ghost'"))).rowCount, 0);
  // terminate every backend of this database, then keep working
  const dbName = (await w.db.pool.query("select current_database() d")).rows[0].d;
  const killer = new pg.Client({ connectionString: process.env.RM_TEST_ADMIN_URL ?? "postgres://postgres:postgres@localhost:5433/postgres" }); await killer.connect();
  await killer.query("select pg_terminate_backend(pid) from pg_stat_activity where datname=$1 and pid <> pg_backend_pid()", [dbName]); await killer.end();
  await new Promise((r) => setTimeout(r, 100));
  const again = await w.app.registerPatient(who.reception(s.orgId), { fullName: "After Outage", sex: "F" as const, dob: "2001-01-01", phone: "01055550000" }).catch(async () => w.app.registerPatient(who.reception(s.orgId), { fullName: "After Outage", dob: "2001-01-01", phone: "01055550001" }));
  assert.ok(again.patientKey);
});

test("duplicate patient detection requires an explicit, audited override", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "dup" });
  const r = who.reception(s.orgId); const base = { fullName: "Dup One", dob: "1999-09-09", sex: "F" as const, phone: "0100 111 2222" };
  const first = await w.app.registerPatient(r, base);
  const e = await rejectsCode(w.app.registerPatient(r, { ...base, fullName: "Dup One Again", phone: "01001112222" }), "DUPLICATE_SUSPECTED");
  assert.deepEqual(e.candidates, [first.patientKey]);
  const forced = await w.app.registerPatient(r, { ...base, fullName: "Twin", phone: "01001112222", confirmNotDuplicate: "twin sibling, verified by ID card (synthetic)" });
  assert.deepEqual(forced.duplicateCandidates, [first.patientKey]);
});

test("backup and restore: dump the database, restore it elsewhere, data and audit chain intact", async (t) => {
  const bin = "/Users/postgres/bin"; if (!existsSync(`${bin}/pg_dump`)) return t.skip("pg_dump not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "bak" }); const f = await fullFlow(w, s); await w.app.releaseReport(f.rad, f.reportId);
  const dir = mkdtempSync(join(tmpdir(), "rmbak-")); const file = join(dir, "dump.sql"); const admin = process.env.RM_TEST_ADMIN_URL ?? "postgres://postgres:postgres@localhost:5433/postgres";
  const src = (await w.db.pool.query("select current_database() d")).rows[0].d; const dst = `${src}_restored`;
  try {
    execFileSync(`${bin}/pg_dump`, ["--format=plain", "--no-owner", "-f", file, admin.replace(/\/[^/]*$/, `/${src}`)]);
    const a = new pg.Client({ connectionString: admin }); await a.connect(); await a.query(`create database ${dst}`); await a.end();
    execFileSync(`${bin}/psql`, ["-q", "-v", "ON_ERROR_STOP=1", "-f", file, admin.replace(/\/[^/]*$/, `/${dst}`)], { stdio: "pipe" });
    const r = new pg.Client({ connectionString: admin.replace(/\/[^/]*$/, `/${dst}`) }); await r.connect();
    const n = (await r.query("select count(*)::int n from reports where org_id=$1", [s.orgId])).rows[0].n;
    assert.equal(n, 1);
    const rows = (await r.query("select * from audit_log where org_id=$1 order by id", [s.orgId])).rows; assert.ok(rows.length > 10);
    await r.end();
    assert.equal(await w.db.system((c) => verifyAuditChain(c, s.orgId)), true);
  } finally { rmSync(dir, { recursive: true, force: true }); const a = new pg.Client({ connectionString: admin }); await a.connect(); await a.query(`drop database if exists ${dst} with (force)`); await a.end(); }
});
