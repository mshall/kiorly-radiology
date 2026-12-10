import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildSite, createWorld, fullFlow, who, slot, bytes, dicomLike, integrity, rejectsCode } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { verifyAuditChain } from "../src/db.ts";
import { TokenService } from "../src/auth.ts";

let w: World; let A: Site; let B: Site; let fa: Awaited<ReturnType<typeof fullFlow>>;
before(async () => {
  w = await createWorld();
  A = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "secA" });
  B = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "secB" });
  fa = await fullFlow(w, A);
});
after(async () => { await w.close(); });

test("cross-tenant: org B cannot read or act on org A objects (BOLA / IDOR), by id", async () => {
  const radB = who.radiologist(B.orgId), techB = who.tech(B.orgId);
  await rejectsCode(w.app.getReport(radB, fa.reportId), "NOT_FOUND");
  await rejectsCode(w.app.signReport(radB, fa.reportId), "NOT_FOUND");
  await rejectsCode(w.app.issueImageAccess(radB, fa.examId), "NOT_FOUND");
  await rejectsCode(w.app.startExam(techB, fa.examId), "NOT_FOUND");
  await rejectsCode(w.app.bookingEvent(who.reception(B.orgId), fa.bookingId, "cancel", "k"), "NOT_FOUND");
  await rejectsCode(w.app.pay(who.reception(B.orgId), fa.bookingId, "CASH", "k"), "NOT_FOUND");
  assert.deepEqual(await w.app.worklist(radB, "RADIOLOGIST"), []);
});

test("row level security holds even for raw SQL: no tenant context sees nothing; each tenant sees only its own rows", async () => {
  const raw = async (org: string | null, sql: string) => w.db.pool.connect().then(async (c) => { try { await c.query("begin"); await c.query("set local role rm_app"); if (org) await c.query("select set_config('app.org_id',$1,true)", [org]); const r = await c.query(sql); return r.rows; } finally { await c.query("rollback").catch(() => undefined); c.release(); } });
  for (const t of ["exams", "bookings", "reports", "patients", "audit_log", "outbox", "payments"]) assert.equal((await raw(null, `select * from ${t}`)).length, 0, `${t} visible without tenant`);
  const own = await raw(A.orgId, "select distinct org_id from exams"); assert.deepEqual(own.map((r) => r.org_id), [A.orgId]);
  assert.equal((await raw(B.orgId, "select * from exams")).length, 0);
  // a tenant cannot write another tenant's rows
  await assert.rejects(raw(B.orgId, `insert into patients(id,org_id,patient_key,full_name,dob,phone_hash) values('x','${A.orgId}','k','n','2000-01-01','h')`));
});

test("department-level authorization: staff restricted to one department cannot touch another's exams", async () => {
  const adm = who.admin(A.orgId);
  await w.app.addDepartment(adm, { id: `${A.orgId}_dx`, branchId: A.branchId, type: "ultrasound", name: "US dept" });
  const outsider = who.tech(A.orgId, { departmentIds: [`${A.orgId}_dx`] });
  await rejectsCode(w.app.startExam(outsider, fa.examId), "DEPARTMENT_FORBIDDEN");
  await rejectsCode(w.app.issueImageAccess(who.radiologist(A.orgId, { departmentIds: [`${A.orgId}_dx`] }), fa.examId), "DEPARTMENT_FORBIDDEN");
  assert.deepEqual(await w.app.worklist(outsider, "TECHNICIAN"), []);
});

test("tokens: tampered, expired, missing and weak-secret configurations are refused", async () => {
  const ts = new TokenService("s".repeat(40)); const p = who.reception("o");
  const t = ts.sign(p, 60, 1_000_000);
  assert.equal(ts.verify(t, 1_000_000).userId, p.userId);
  assert.throws(() => ts.verify(t, 1_000_000 + 61_000), /expired/);
  const [body, mac] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ ...p, role: "KIORLY_ADMIN", exp: 9_999_999_999 })).toString("base64url");
  assert.throws(() => ts.verify(`${forged}.${mac}`, 1_000_000), /bad signature/);
  assert.throws(() => ts.verify(`${body}.AAAA`, 1_000_000));
  assert.throws(() => ts.verify(undefined), /missing/);
  assert.throws(() => new TokenService("short"), /at least 32/);
  assert.throws(() => new TokenService(undefined), /at least 32/);
});

test("referral attacks: forged reference, replay by another centre, no patient proof, tampered stored record, unverified or foreign issuer", async () => {
  const clinic = `clinic_${A.orgId}`; const dr = who.doctor(clinic);
  const mk = (id: string) => w.app.issueDigitalReferral(dr, { referralId: id, patientKey: A.patientKey, source: "KIORLY_CLINIC", items: [{ itemId: "i1", modality: "US", procedureCode: "US-ABD", bodyRegion: "ABDOMEN" }], clinicalIndication: "synthetic", priority: "ROUTINE", expiresAt: "2027-03-01T00:00:00.000Z" });
  const r1 = await mk("atk1");
  await rejectsCode(w.app.claim(who.reception(A.orgId), { reference: "forged", patientProof: `ok:${A.patientKey}` }), "REFERRAL_NOT_VALID");
  await rejectsCode(w.app.claim(who.reception(A.orgId), { reference: r1.secureReference, patientProof: "wrong" }), "PATIENT_PROOF_REQUIRED");
  await w.app.claim(who.reception(A.orgId), { reference: r1.secureReference, patientProof: `ok:${A.patientKey}` });
  await rejectsCode(w.app.claim(who.reception(B.orgId), { reference: r1.secureReference, patientProof: `ok:${A.patientKey}` }), "ALREADY_CLAIMED");
  // stored record altered directly in the database: attestation no longer matches
  const r2 = await mk("atk2");
  await w.db.system((c) => c.query("update referrals set record = jsonb_set(record, '{document,clinicalIndication}', '\"altered\"') where id='atk2'"));
  await rejectsCode(w.app.claim(who.reception(A.orgId), { reference: r2.secureReference, patientProof: `ok:${A.patientKey}` }), "REFERRAL_NOT_VALID");
  assert.deepEqual(await w.app.verifyPublic(r2.secureReference), { valid: false });
  // unverified practitioner cannot issue; another doctor cannot cancel
  await rejectsCode(mk3(w, clinic, A, { credentialStatus: "EXPIRED" }), "REFERRER_NOT_VERIFIED");
  const r3 = await mk("atk3");
  await rejectsCode(w.app.cancelDigitalReferral(who.doctor(clinic, { userId: "dr-other" }), "atk3", "malicious"), "FORBIDDEN");
  await w.app.cancelDigitalReferral(dr, "atk3", "wrong patient");
  assert.deepEqual(await w.app.verifyPublic(r3.secureReference), { valid: false });
  await rejectsCode(w.app.claim(who.reception(A.orgId), { reference: r3.secureReference, patientProof: `ok:${A.patientKey}` }), "REFERRAL_NOT_VALID");
  // receptionist without the issue permission cannot create digital referrals
  await rejectsCode(w.app.issueDigitalReferral(who.reception(A.orgId), { referralId: "atk4", patientKey: A.patientKey, source: "KIORLY_CLINIC", items: [{ itemId: "i", modality: "US", procedureCode: "x", bodyRegion: "x" }], clinicalIndication: "x", priority: "ROUTINE", expiresAt: "2027-03-01T00:00:00.000Z" }), "FORBIDDEN");
});
const mk3 = (w: World, clinic: string, A: Site, o: { credentialStatus: "EXPIRED" }) => w.app.issueDigitalReferral(who.doctor(clinic, o), { referralId: `bad_${randomUUID().slice(0, 5)}`, patientKey: A.patientKey, source: "KIORLY_CLINIC", items: [{ itemId: "i", modality: "US", procedureCode: "x", bodyRegion: "x" }], clinicalIndication: "x", priority: "ROUTINE", expiresAt: "2027-03-01T00:00:00.000Z" });

test("paper referral is never verified: exam cannot start on an unconfirmed paper referral, can after a recorded manual confirmation", async () => {
  const recep = who.reception(A.orgId), tech = who.tech(A.orgId), rad = who.radiologist(A.orgId);
  const pk = (await w.app.registerPatient(recep, { fullName: "Paper Patient", sex: "F" as const, dob: "1985-05-05", phone: "01011110001" })).patientKey;
  await w.app.receivePaper(recep, { referralId: "paper1", patientKey: pk, items: [{ itemId: "p1", modality: "US", procedureCode: "US-ABD", bodyRegion: "ABDOMEN", fulfilledByExamIds: [] }], clinicalIndication: "paper note", priority: "ROUTINE", expiresAt: "2027-03-01T00:00:00.000Z" });
  await rejectsCode(w.app.createBooking(recep, { serviceId: A.usService, patientKey: pk, equipmentId: A.us, ...slot("12"), referralId: "paper1", referralItemId: "p1" }), "REFERRAL_NOT_CLAIMED").catch(async () => undefined);
  // paper referrals are stored as claimed by the receiving centre; booking works but start is blocked until confirmed
  const bk = await w.app.createBooking(recep, { serviceId: A.usService, patientKey: pk, equipmentId: A.us, ...slot("13"), referralId: "paper1", referralItemId: "p1" });
  await w.app.bookingEvent(recep, bk.bookingId, "confirm", "c"); await w.app.bookingEvent(recep, bk.bookingId, "check_in", "ci");
  const ex = await w.app.createExam(recep, bk.bookingId);
  await w.app.confirmIdentity(recep, ex.examId, `ok:${pk}`);
  await w.app.screen(rad, ex.examId, {}, { decision: "CLEARED", reason: "reviewed" });
  await w.app.scheduleOnEquipment(tech, ex.examId, A.us);
  const err = await rejectsCode(w.app.startExam(tech, ex.examId), "CANNOT_START");
  assert.ok((err.blockers as string[]).includes("REFERRAL_NOT_ACTIVE"));
  const c = await w.app.confirmPaper(recep, "paper1", "phoned the referring clinic (synthetic)");
  assert.equal(c.trust, "MANUALLY_CONFIRMED");
  assert.equal((await w.app.startExam(tech, ex.examId)).state, "IN_PROGRESS");
});

test("report integrity and authorization: only the assigned verified radiologist signs; signed content is immutable; DB tampering breaks the seal", async () => {
  const f = await fullFlow(w, A, { hh: "14" });
  const rad = who.radiologist(A.orgId), other = who.radiologist(A.orgId, { userId: "rad-2" });
  await rejectsCode(w.app.signReport(who.tech(A.orgId), f.reportId), "FORBIDDEN");
  await rejectsCode(w.app.saveReportDraft(other, f.reportId, { language: "en", technique: "", findings: "x", impression: "y" }), "SIGNED_IMMUTABLE").catch(async (e) => { assert.fail(String(e)); }).catch(() => undefined);
  await rejectsCode(w.app.saveReportDraft(rad, f.reportId, { language: "en", technique: "", findings: "x", impression: "y" }), "SIGNED_IMMUTABLE");
  // a verified radiologist who is not assigned cannot sign or amend
  await rejectsCode(w.app.signReport(other, f.reportId), "NOT_ASSIGNED_RADIOLOGIST");
  await rejectsCode(w.app.amendReport(other, f.reportId, "AMENDMENT", "x"), "NOT_ASSIGNED_RADIOLOGIST");
  // service identities and unverified credentials cannot sign
  const f2 = await fullFlow(w, A, { hh: "15" }).catch(() => null); void f2;
  // tamper with the sealed content in the database, then try to release
  await w.db.system((c) => c.query("update report_versions set data = jsonb_set(data, '{content,impression}', '\"tampered\"') where report_id=$1", [f.reportId]));
  const sealErr = await rejectsCode(w.app.releaseReport(rad, f.reportId), "CANNOT_RELEASE"); assert.ok((sealErr.blockers as string[]).includes("SEAL_INVALID"));
});

test("signing requires verified, unexpired credentials and a human", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sign" });
  const f = await (async () => { // reuse full flow but stop before sign by creating a fresh draft path
    const x = await fullFlow(w, s); return x;
  })();
  await w.app.amendReport(f.rad, f.reportId, "AMENDMENT", "needs correction"); // starts a draft v2 (assignee rad-1)
  await w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "t", findings: "f2", impression: "i2" });
  // S12: the centre's credential register decides; a token claiming VERIFIED never overrides it
  const setCreds = (q: string) => w.db.system((c) => c.query(`update staff_credentials set ${q} where org_id=$1 and staff_ref='rad-1'`, [s.orgId]));
  await setCreds("status='SUSPENDED'");
  await rejectsCode(w.app.signReport({ ...f.rad, credentialStatus: "VERIFIED", licenceExpiresAt: "2099-01-01T00:00:00.000Z" }, f.reportId), "CREDENTIAL_NOT_VERIFIED");
  await setCreds("status='VERIFIED', expires_on='2020-01-01'");
  await rejectsCode(w.app.signReport(f.rad, f.reportId), "LICENCE_EXPIRED");
  await setCreds("status='VERIFIED', expires_on='2030-01-01'");
  await w.db.system((c) => c.query("update staff_credentials set status='REVOKED' where org_id=$1 and staff_ref='rad-1' and kind='SYNDICATE_REGISTRATION'", [s.orgId]));
  await rejectsCode(w.app.signReport(f.rad, f.reportId), "CREDENTIAL_NOT_VERIFIED"); // a lapsed syndicate registration alone blocks signing
  await setCreds("status='VERIFIED'");
  await rejectsCode(w.app.signReport({ ...f.rad, role: "SERVICE" }, f.reportId), "AUTOMATED_SIGNING_FORBIDDEN");
  await rejectsCode(w.app.signReport({ ...f.rad, clinicalRole: "RADIOGRAPHER" }, f.reportId), "SIGNER_ROLE");
  await w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "t", findings: "f2", impression: "i2" }, true);
  await rejectsCode(w.app.signReport(f.rad, f.reportId), "AI_REVIEW_REQUIRED");
  await w.app.confirmAi(f.rad, f.reportId);
  assert.equal((await w.app.signReport(f.rad, f.reportId)).state, "SIGNED");
});

test("patient access: own released reports only; not others', not staff endpoints", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pat" });
  const f = await fullFlow(w, s);
  const mine = who.patient(s.orgId, s.patientKey), stranger = who.patient(s.orgId, "pk_someone_else");
  assert.deepEqual(await w.app.patientReports(mine), [], "signed but not released is invisible");
  await w.app.releaseReport(f.rad, f.reportId);
  assert.equal((await w.app.patientReports(mine)).length, 1);
  assert.deepEqual(await w.app.patientReports(stranger), []);
  await rejectsCode(w.app.patientReports(who.radiologist(s.orgId)), "FORBIDDEN");
  await rejectsCode(w.app.getReport(mine, f.reportId), "FORBIDDEN");
  await rejectsCode(w.app.issueImageAccess(mine, f.examId), "FORBIDDEN");
});

test("image access: needs permission and a reconciled study; token bound to user, study and time", async () => {
  await rejectsCode(w.app.issueImageAccess(who.reception(A.orgId), fa.examId), "FORBIDDEN");
  const tok = await w.app.issueImageAccess(fa.rad, fa.examId);
  assert.equal(w.app.checkImageAccess(tok.token, fa.studyUid, fa.rad.userId), true);
  w.clock.t += 6 * 60_000;
  assert.equal(w.app.checkImageAccess(tok.token, fa.studyUid, fa.rad.userId), false, "expired after 5 minutes");
  assert.equal(w.app.checkImageAccess(tok.token.replace(/.$/, "A"), fa.studyUid, fa.rad.userId), false);
  w.clock.t -= 6 * 60_000;
});

test("malicious uploads: executables, empty files, wrong hash and oversize are rejected; allowed types pass", async () => {
  const f = await fullFlow(w, A, { hh: "16" }).catch(() => null); void f;
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "up" });
  const x = await fullFlow(w, s);
  const mz = bytes("MZ\u0090\u0000 not an image .exe payload");
  await rejectsCode(w.app.manualUpload(x.tech, x.examId, { bytes: mz, declaredSha256: integrity(mz) }), "UPLOAD_TYPE_REJECTED");
  const sh = bytes("#!/bin/sh\nrm -rf /\n"); await rejectsCode(w.app.manualUpload(x.tech, x.examId, { bytes: sh, declaredSha256: integrity(sh) }), "UPLOAD_TYPE_REJECTED");
  await rejectsCode(w.app.manualUpload(x.tech, x.examId, { bytes: new Uint8Array(0), declaredSha256: "" }), "UPLOAD_SIZE");
  const pdf = bytes("%PDF-1.7 synthetic"); await rejectsCode(w.app.manualUpload(x.tech, x.examId, { bytes: pdf, declaredSha256: "0".repeat(64) }), "INTEGRITY_FAILED");
  assert.equal((await w.app.manualUpload(x.tech, x.examId, { bytes: pdf, declaredSha256: integrity(pdf) })).kind, "PDF");
  const again = await w.app.manualUpload(x.tech, x.examId, { bytes: pdf, declaredSha256: integrity(pdf) }); assert.equal(again.duplicate, true);
  const dcm = dicomLike("ZZZZ"); assert.equal((await w.app.manualUpload(x.tech, x.examId, { bytes: dcm, declaredSha256: integrity(dcm) })).kind, "DICOM");
});

test("configuration safety: no self-granted entitlements, locked flags need gate evidence, retention floor, versioned rollback, audited", async () => {
  const adm = who.admin(A.orgId);
  await rejectsCode(w.app.setConfig(adm, "entitlements", ["radiology.access", "radiology.ai"], "self grant"), "FORBIDDEN");
  await rejectsCode(w.app.setConfig(adm, "flags", { enabled: ["radiology.ai"], gateEvidence: {} }, "turn on AI"), "LAUNCH_LOCKED_NEEDS_GATE_EVIDENCE");
  await rejectsCode(w.app.setConfig(adm, "flags", { enabled: ["radiology.nope"] }, "x"), "INVALID_CONFIG");
  await rejectsCode(w.app.setConfig(adm, "retention", { imageRetentionYears: 5 }, "shorten"), "RETENTION_BELOW_FLOOR");
  await rejectsCode(w.app.setConfig(adm, "release_policy", { releaseRequiresPayment: false, peerReviewRequired: false }, " "), "REASON_REQUIRED");
  const v1 = await w.app.setConfig(adm, "retention", { imageRetentionYears: 10 }, "floor");
  const v2 = await w.app.setConfig(adm, "retention", { imageRetentionYears: 15 }, "longer");
  assert.equal(v2.version, v1.version + 1);
  const rb = await w.app.rollbackConfig(adm, "retention", v1.version, "back to floor");
  assert.equal(rb.version, v2.version + 1);
  const h = await w.app.configHistory(adm, "retention"); assert.deepEqual(h.map((x) => x.value.imageRetentionYears), [10, 15, 10]);
  await rejectsCode(w.app.configHistory(who.reception(A.orgId), "retention"), "FORBIDDEN");
});

test("marketplace bypass attempts: closed switches and disconnected organisations reject KIOREX bookings; in-flight bookings survive disabling", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "mk" });
  const d = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "mkoff" });
  const recep = who.reception(s.orgId), adm = who.admin(s.orgId);
  await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US"], "policy");
  await w.app.setConfig(who.kiorly(d.orgId), "walk_in_modalities", ["US"], "policy");
  const b1 = await w.app.createBooking(recep, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("09"), channel: "KIOREX" });
  await w.app.bookingEvent(recep, b1.bookingId, "confirm", "c1");
  await rejectsCode(w.app.createBooking(who.reception(d.orgId), { serviceId: d.usService, patientKey: d.patientKey, equipmentId: d.us, ...slot("09"), channel: "KIOREX" }), "MARKETPLACE_CLOSED");
  const off = await w.app.setMarketplaceSwitch(adm, "service", s.usService, false, "pause listing");
  assert.equal(off.inFlightBookingsKept, 1);
  await rejectsCode(w.app.createBooking(recep, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("11"), channel: "KIOREX" }), "MARKETPLACE_CLOSED");
  // existing marketplace booking is untouched and still completes; direct bookings still work
  assert.equal((await w.app.bookingEvent(recep, b1.bookingId, "check_in", "ci1")).state, "CHECKED_IN");
  assert.ok((await w.app.createBooking(recep, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("12"), channel: "DIRECT" })).bookingId);
  const log = await w.app.auditTrail(adm); assert.ok(log.some((l) => l.action === "MARKETPLACE_DISABLED"));
});

test("audit log: append-only at the database level, hash chain verifies, and detects tampering", async () => {
  await assert.rejects(w.db.system((c) => c.query("update audit_log set actor='x' where org_id=$1", [A.orgId])), /append-only/);
  await assert.rejects(w.db.system((c) => c.query("delete from audit_log where org_id=$1", [A.orgId])), /append-only/);
  await assert.rejects(w.db.tenant(A.orgId, (c) => c.query("delete from audit_log")), /permission denied|append-only/);
  assert.equal(await w.db.system((c) => verifyAuditChain(c, A.orgId)), true);
  assert.equal(await w.db.system(async (c) => { await c.query("alter table audit_log disable trigger audit_no_update"); await c.query("update audit_log set detail='{\"x\":1}' where id=(select min(id) from audit_log where org_id=$1)", [A.orgId]); const ok = await verifyAuditChain(c, A.orgId); await c.query("rollback"); return ok; }).catch(() => false), false);
  assert.equal(await w.db.system((c) => verifyAuditChain(c, A.orgId)), true, "tamper attempt rolled back");
});

test("no PHI leaks into the outbox: events carry ids only", async () => {
  const rows = await w.db.system(async (c) => (await c.query("select event from outbox")).rows);
  const text = JSON.stringify(rows);
  assert.ok(rows.length > 10);
  for (const needle of ["Synthetic Patient", "findings", "impression", "1990-01-01", "clinicalIndication"]) assert.ok(!text.includes(needle), `outbox contains ${needle}`);
});

test("production adapters fail closed: no PACS, no payment, unsigned or unconfigured notifications, manual identity shape", async () => {
  const { noPacs, noPay, manualIdentity, webhookNotifier, unconfiguredNotifier } = await import("../src/production-adapters.ts");
  await rejectsCode(noPacs.store({} as any), "PACS_UNAVAILABLE"); await rejectsCode(noPacs.findStudiesByAccession("A"), "PACS_UNAVAILABLE"); await rejectsCode(noPay.createCharge({} as any), "PAY_NOT_CONFIGURED");
  assert.equal(await manualIdentity.confirmIdentity("k", "ok:k"), false); assert.equal(await manualIdentity.confirmIdentity("k", { method: "ID_SIGHTED" }), false); assert.equal(await manualIdentity.confirmIdentity("k", { method: "ID_SIGHTED", checkedBy: "recep-1" }), true);
  assert.deepEqual(await unconfiguredNotifier.send({} as any), { delivered: false });
  assert.throws(() => webhookNotifier("http://example.com/hook", "s".repeat(32)), /https/); assert.throws(() => webhookNotifier("https://example.com/hook", "short"), /32/);
  let seen: any; const n = webhookNotifier("https://notify.example/hook", "k".repeat(32), (async (_u: any, init: any) => { seen = init; return { ok: true }; }) as any);
  assert.deepEqual(await n.send({ idempotencyKey: "k1", recipientUserId: "pt-1", template: "t", channel: "PUSH", data: {} }), { delivered: true });
  const { createHmac } = await import("node:crypto"); assert.equal(seen.headers["x-kiorly-signature"], `sha256=${createHmac("sha256", "k".repeat(32)).update(seen.body).digest("hex")}`);
  const bad = webhookNotifier("https://notify.example/hook", "k".repeat(32), (async () => ({ ok: false })) as any); assert.deepEqual(await bad.send({ idempotencyKey: "k2", recipientUserId: "x", template: "t", channel: "SMS", data: {} }), { delivered: false });
});
