import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createWorld, buildSite, who, fullFlow, rejectsCode, slot, bytes, draftFlow as draftFlow_ } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { randomUUID } from "node:crypto";

let w: World;
const draftFlow = (s: Site, hh: string) => draftFlow_(w, s, hh);
before(async () => { w = await createWorld(); });
after(async () => { await w.close(); });

async function released(s: Site, hh: string, o: { lang?: "en" | "ar" } = {}) {
  const f = await fullFlow(w, s, { hh });
  if (o.lang === "ar") { /* content already signed in English by fullFlow; Arabic variant built below */ }
  await w.app.releaseReport(f.rad, f.reportId);
  return f;
}

test("templates: per-centre, versioned, apply into the open draft only, modality enforced, tenant isolated", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "tpl" }); const adm = who.admin(s.orgId);
  const t = await w.app.createTemplate(adm, { modality: "CT", nameEn: "CT head normal", nameAr: "مقطعية مخ", language: "en", technique: "Axial", findings: "Normal.", impression: "No acute abnormality." });
  const wrong = await w.app.createTemplate(adm, { modality: "US", nameEn: "US", language: "en", findings: "x", impression: "y" });
  await rejectsCode(w.app.createTemplate(who.reception(s.orgId), { modality: "CT", nameEn: "x", language: "en" }), "FORBIDDEN");
  await rejectsCode(w.app.createTemplate(adm, { modality: "NOPE", nameEn: "x", language: "en" }), "INVALID_TEMPLATE");
  const f = await fullFlow(w, s, { hh: "09" }).catch(() => null); void f;
  // a second exam stays in draft: build the flow but do not sign
  const clinic = `clinic_${s.orgId}`; void clinic;
  const f2 = await draftFlow(s, "10");
  const out = await w.app.applyTemplate(f2.rad, f2.reportId, t.id);
  assert.equal(out.content.findings, "Normal.");
  await rejectsCode(w.app.applyTemplate(f2.rad, f2.reportId, wrong.id), "TEMPLATE_MODALITY_MISMATCH");
  await rejectsCode(w.app.applyTemplate(who.radiologist(s.orgId, { userId: "someone-else" }), f2.reportId, t.id), "NOT_ASSIGNED_RADIOLOGIST");
  const up = await w.app.updateTemplate(adm, t.id, { findings: "Normal v2." }); assert.equal(up.version, 2);
  await w.app.updateTemplate(adm, t.id, { active: false });
  await rejectsCode(w.app.applyTemplate(f2.rad, f2.reportId, t.id), "NOT_FOUND");
  assert.equal((await w.app.listTemplates(who.radiologist(s.orgId))).some((x: any) => x.id === t.id), false, "inactive hidden from radiologists");
  const other = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "tpl2" });
  assert.equal((await w.app.listTemplates(who.admin(other.orgId))).length, 0, "tenant isolation");
  await w.app.signReport(f2.rad, f2.reportId);
  await rejectsCode(w.app.applyTemplate(f2.rad, f2.reportId, wrong.id), "SIGNED_IMMUTABLE");
});

test("peer review: sign is blocked until another radiologist approves; self review refused; returned goes back to draft", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "peer" }); const adm = who.admin(s.orgId);
  await w.app.setConfig(adm, "release_policy", { releaseRequiresPayment: false, peerReviewRequired: true }, "peer review on");
  const f = await draftFlow(s, "09");
  await w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "t", findings: "f (synthetic)", impression: "i (synthetic)" });
  await rejectsCode(w.app.signReport(f.rad, f.reportId), "PEER_REVIEW_REQUIRED");
  await w.app.submitReportForReview(f.rad, f.reportId);
  await rejectsCode(w.app.signReport(f.rad, f.reportId), "PEER_REVIEW_REQUIRED");
  const reviewer = who.radiologist(s.orgId, { userId: "rad-2" });
  assert.equal((await w.app.peerReviewQueue(reviewer)).length, 1);
  assert.equal((await w.app.peerReviewQueue(f.rad)).length, 0, "own reports never appear in your queue");
  await rejectsCode(w.app.reviewReport(f.rad, f.reportId, "APPROVED", ""), "SELF_REVIEW_FORBIDDEN");
  await rejectsCode(w.app.reviewReport(who.reception(s.orgId), f.reportId, "APPROVED", ""), "FORBIDDEN");
  await rejectsCode(w.app.reviewReport(reviewer, f.reportId, "RETURNED", ""), "REASON_REQUIRED");
  assert.equal((await w.app.reviewReport(reviewer, f.reportId, "RETURNED", "measure the lesion")).state, "DRAFT");
  await w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "t", findings: "f2 (synthetic)", impression: "i2 (synthetic)" });
  await w.app.submitReportForReview(f.rad, f.reportId);
  assert.equal((await w.app.reviewReport(reviewer, f.reportId, "APPROVED", "")).state, "IN_REVIEW");
  assert.equal((await w.app.signReport(f.rad, f.reportId)).state, "SIGNED");
});

test("reassigning an open report: admin only, drafts and reviews only, new owner edits, old owner cannot", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "reas" }); const adm = who.admin(s.orgId);
  const f = await draftFlow(s, "09"); const other = who.radiologist(s.orgId, { userId: "rad-9" });
  await rejectsCode(w.app.reassignReport(f.rad, f.reportId, "rad-9", "leave"), "FORBIDDEN"); await rejectsCode(w.app.reassignReport(adm, f.reportId, "rad-9", ""), "REASON_REQUIRED");
  await w.app.reassignReport(adm, f.reportId, "rad-9", "annual leave");
  await rejectsCode(w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "", findings: "a", impression: "b" }), "NOT_ASSIGNED_RADIOLOGIST");
  await w.app.saveReportDraft(other, f.reportId, { language: "en", technique: "", findings: "a (synthetic)", impression: "b (synthetic)" }); await w.app.signReport(other, f.reportId);
  await rejectsCode(w.app.reassignReport(adm, f.reportId, "rad-1", "oops"), "INVALID_TRANSITION");
});

test("sealed document, public verification and tamper detection", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "seal" });
  const f = await fullFlow(w, s, { hh: "09" });
  await rejectsCode(w.app.sealedDocument(f.rad, f.reportId, "html"), "REPORT_NOT_RELEASED");
  await w.app.releaseReport(f.rad, f.reportId);
  const doc = (await w.app.sealedDocumentJson(f.rad, f.reportId)).document;
  assert.match(doc.verificationCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const ok = await w.app.verifyReportPublic(doc.verificationCode.toLowerCase());
  assert.equal(ok.valid, true); assert.equal(ok.status, "CURRENT"); assert.deepEqual(Object.keys(ok).sort(), ["centre", "signedAt", "status", "valid", "versionNo"], "no clinical or patient content in the public answer");
  assert.deepEqual(await w.app.verifyReportPublic("AAAA-AAAA-AAAA"), { valid: false });
  assert.deepEqual(await w.app.verifyReportPublic("x"), { valid: false });
  const html = (await w.app.sealedDocument(f.rad, f.reportId, "html")).body.toString();
  assert.ok(!/<script|onerror=|javascript:/i.test(html)); assert.match(html, /Synthetic Patient/); assert.match(html, new RegExp(doc.verificationCode));
  const pdf = (await w.app.sealedDocument(f.rad, f.reportId, "pdf")).body; assert.equal(pdf.subarray(0, 5).toString(), "%PDF-"); assert.ok(pdf.toString("latin1").includes(doc.accession)); assert.ok(pdf.toString("latin1").trimEnd().endsWith("%%EOF"));
  // amendment supersedes: the old code now reports SUPERSEDED once the new version is released
  await w.app.amendReport(f.rad, f.reportId, "AMENDMENT", "laterality corrected");
  await w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "t", findings: "corrected (synthetic)", impression: "corrected (synthetic)" });
  await w.app.signReport(f.rad, f.reportId); await w.app.releaseReport(f.rad, f.reportId);
  assert.equal((await w.app.verifyReportPublic(doc.verificationCode)).status, "SUPERSEDED");
  const d2 = (await w.app.sealedDocumentJson(f.rad, f.reportId)).document; assert.equal(d2.versionNo, 2); assert.equal(d2.kind, "AMENDMENT"); assert.notEqual(d2.verificationCode, doc.verificationCode);
  // tamper: edit the stored content of a released version in the database; the public check and the document both refuse
  await w.db.system((c) => c.query("update report_versions set data = jsonb_set(data, '{content,findings}', '\"tampered\"') where report_id=$1 and version_no=2", [f.reportId]));
  assert.deepEqual(await w.app.verifyReportPublic(d2.verificationCode), { valid: false });
  await rejectsCode(w.app.sealedDocumentJson(f.rad, f.reportId), "SEAL_BROKEN");
});

test("Arabic report: printable document is right-to-left; the Latin-only PDF refuses rather than garble", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "arpdf" });
  const f = await draftFlow(s, "09");
  await w.app.saveReportDraft(f.rad, f.reportId, { language: "ar", technique: "مقاطع", findings: "لا توجد علامات حادة (تجريبي)", impression: "طبيعي (تجريبي)" });
  await w.app.signReport(f.rad, f.reportId); await w.app.releaseReport(f.rad, f.reportId);
  const html = (await w.app.sealedDocument(f.rad, f.reportId, "html")).body.toString(); assert.match(html, /dir="rtl"/); assert.match(html, /lang="ar"/);
  await rejectsCode(w.app.sealedDocument(f.rad, f.reportId, "pdf"), "PDF_FONT_REQUIRED");
});

test("sharing: consent basis required, released only, expiry, revocation, access trail, patient self-service, no cross-patient", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "share" });
  const f = await fullFlow(w, s, { hh: "09" });
  await rejectsCode(w.app.createShare(f.rad, f.reportId, { audience: "PATIENT", basis: "PATIENT_REQUEST", consentBy: "patient" }), "REPORT_NOT_RELEASED");
  await w.app.releaseReport(f.rad, f.reportId);
  await rejectsCode(w.app.createShare(f.rad, f.reportId, { audience: "THIRD_PARTY", basis: "REFERRING_CLINICIAN_OF_RECORD" as any, consentBy: "x" }), "CONSENT_REQUIRED");
  await rejectsCode(w.app.createShare(f.rad, f.reportId, { audience: "THIRD_PARTY", basis: "PATIENT_REQUEST", consentBy: "" }), "CONSENT_REQUIRED");
  await rejectsCode(w.app.createShare(f.rad, f.reportId, { audience: "PATIENT", basis: "PATIENT_REQUEST", consentBy: "p", expiresInHours: 999 }), "INVALID_EXPIRY");
  await rejectsCode(w.app.createShare(who.reception(s.orgId), f.reportId, { audience: "PATIENT", basis: "PATIENT_REQUEST", consentBy: "p" }), "FORBIDDEN");
  const sh = await w.app.createShare(f.rad, f.reportId, { audience: "REFERRER", basis: "REFERRING_CLINICIAN_OF_RECORD", consentBy: "dr-ref", expiresInHours: 24 });
  const opened = JSON.parse((await w.app.openShare(sh.token, "json")).body.toString()); assert.equal(opened.document.accession.length > 0, true);
  assert.match((await w.app.openShare(sh.token, "html")).body.toString(), /Radiology report/);
  const list = await w.app.listShares(f.rad, f.reportId); assert.equal(list[0].access_count, 2); assert.ok(!JSON.stringify(list).includes(sh.token), "the token is never listed");
  await rejectsCode(w.app.openShare("not-a-token"), "NOT_FOUND");
  await w.app.revokeShare(f.rad, sh.shareId); await rejectsCode(w.app.openShare(sh.token), "NOT_FOUND");
  w.clock.t += 25 * 3600_000; const sh2Time = await w.app.createShare(f.rad, f.reportId, { audience: "PATIENT", basis: "PATIENT_REQUEST", consentBy: "pt", expiresInHours: 1 });
  w.clock.t += 2 * 3600_000; await rejectsCode(w.app.openShare(sh2Time.token), "NOT_FOUND");
  const audit = await w.app.auditTrail(who.admin(s.orgId)); assert.ok(audit.some((a: any) => a.action === "SHARE_OPENED") && audit.some((a: any) => a.action === "REPORT_SHARED"));
  // patient self-service
  const pt = who.patient(s.orgId, s.patientKey);
  const own = await w.app.patientShare(pt, f.reportId, { audience: "THIRD_PARTY", expiresInHours: 2 }); assert.ok(own.token);
  await rejectsCode(w.app.patientShare(who.patient(s.orgId, "someone-else"), f.reportId, { audience: "THIRD_PARTY" }), "NOT_FOUND");
  await rejectsCode(w.app.patientShare(who.radiologist(s.orgId), f.reportId, { audience: "THIRD_PARTY" }), "FORBIDDEN");
});

test("patient app: list, report, printable document; images only when the centre allows and a study exists", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "papp" }); const adm = who.admin(s.orgId);
  const f = await fullFlow(w, s, { hh: "09" }); const pt = who.patient(s.orgId, s.patientKey);
  assert.equal((await w.app.patientReportList(pt)).length, 0, "nothing before release");
  await rejectsCode(w.app.patientReport(pt, f.reportId), "NOT_FOUND");
  await w.app.releaseReport(f.rad, f.reportId);
  const l = await w.app.patientReportList(pt); assert.equal(l.length, 1); assert.equal(l[0].state, "RELEASED");
  const r = await w.app.patientReport(pt, f.reportId); assert.equal(r.imagesAvailable, false); assert.match(r.document.findings, /synthetic/);
  assert.match((await w.app.patientDocument(pt, f.reportId)).body.toString(), /dir="ltr"/);
  await rejectsCode(w.app.patientReport(who.patient(s.orgId, "other"), f.reportId), "NOT_FOUND");
  await rejectsCode(w.app.patientImageAccess(pt, f.reportId), "FEATURE_DISABLED");
  await w.app.setConfig(adm, "release_policy", { releaseRequiresPayment: false, peerReviewRequired: false, patientImages: true }, "patient images on");
  assert.equal((await w.app.patientReport(pt, f.reportId)).imagesAvailable, true);
  const tok = await w.app.patientImageAccess(pt, f.reportId); assert.equal(tok.expiresInSeconds, 300); assert.equal(w.app.checkImageAccess(tok.token, tok.studyUid, pt.userId), true); assert.equal(w.app.checkImageAccess(tok.token, tok.studyUid, "other"), false);
  await rejectsCode(w.app.patientImageAccess(who.patient(s.orgId, "other"), f.reportId), "NOT_FOUND");
});

test("billing hook: one charge per completed exam, invoice numbering, void, CSV without patient names and formula-safe", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "bill" }); const adm = who.admin(s.orgId);
  const f = await fullFlow(w, s, { hh: "09", until: "acquired" });
  const ch = await w.app.listCharges(adm); assert.equal(ch.length, 1); assert.equal(Number(ch[0].amount_minor), 120000); assert.equal(ch[0].status, "CAPTURED");
  await rejectsCode(w.app.listCharges(who.reception(s.orgId)), "FORBIDDEN");
  const inv = await w.app.issueInvoice(adm, f.bookingId); assert.match(inv.number, /^[A-Z0-9]+-2027-000001$/); assert.equal(inv.totalMinor, 120000);
  assert.equal((await w.app.issueInvoice(adm, f.bookingId)).replayed, true);
  assert.equal((await w.app.listCharges(adm, "INVOICED")).length, 1);
  await rejectsCode(w.app.voidCharge(adm, ch[0].id, "x"), "INVALID_TRANSITION");
  const f2 = await fullFlow(w, s, { hh: "11", until: "acquired" });
  const c2 = (await w.app.listCharges(adm, "CAPTURED"))[0]; await rejectsCode(w.app.voidCharge(adm, c2.id, ""), "REASON_REQUIRED");
  await w.app.voidCharge(adm, c2.id, "duplicate booking"); await rejectsCode(w.app.issueInvoice(adm, f2.bookingId), "NO_CHARGES");
  const csv = await w.app.exportChargesCsv(adm); assert.match(csv, /^date,accession,code,amount_minor,payer,status,invoice\n/); assert.ok(!csv.includes("Synthetic Patient")); assert.equal(csv.trim().split("\n").length, 3);
  await w.app.completeAcquisition(f.tech, f.examId, "COMPLETE").catch(() => undefined);
  assert.equal((await w.app.listCharges(adm)).length, 2, "completing again never double-charges");
  const kp = await w.app.kpis(adm, "2020-01-01", "2099-12-31"); assert.equal(kp.billedMinor, 120000);
});

test("modality worklist and MPPS: deterministic study UID, AE title required, MPPS never starts an exam, replay safe", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "mwl" }); const adm = who.admin(s.orgId);
  const gw = { ...who.admin(s.orgId, { userId: "edge-gw", role: "SERVICE" as const }), permissions: ["radiology.gateway"] };
  const f = await fullFlow(w, s, { hh: "09", until: "acquired" }).catch(() => null); void f;
  // a second exam stopped after scheduling
  const clinicDoc = who.doctor(`clinic_${s.orgId}`); void clinicDoc;
  const sched = await scheduledOnly(s, "13");
  await rejectsCode(w.app.modalityWorklist(gw, s.ct, "2027-01-11"), "AE_TITLE_REQUIRED");
  await rejectsCode(w.app.setAeTitle(adm, s.ct, "TOO LONG AE TITLE!!"), "INVALID_AE_TITLE");
  await w.app.setAeTitle(adm, s.ct, "CT_ROOM_1");
  const wl = await w.app.modalityWorklist(gw, s.ct, "2027-01-11"); assert.equal(wl.items.length, 1); assert.equal(wl.items[0]!.accession, sched.accession);
  assert.equal(Buffer.from(wl.items[0]!.dicomBase64, "base64").subarray(128, 132).toString(), "DICM");
  assert.equal((await w.app.modalityWorklist(gw, s.ct, "2027-01-11")).items[0]!.studyInstanceUid, wl.items[0]!.studyInstanceUid, "stable UID per accession");
  await rejectsCode(w.app.modalityWorklist(who.reception(s.orgId), s.ct, "2027-01-11"), "FORBIDDEN");
  const sop = "1.2.826.0.1.3680043.2.1125.1";
  assert.equal((await w.app.applyMpps(gw, { sopInstanceUid: sop, status: "IN PROGRESS", accessionNumber: sched.accession, stationAet: "CT_ROOM_1" })).outcome, "NEEDS_HUMAN_START");
  assert.equal((await w.app.applyMpps(gw, { sopInstanceUid: sop, status: "IN PROGRESS", accessionNumber: sched.accession, stationAet: "CT_ROOM_1" })).outcome, "REPLAYED");
  assert.equal((await w.app.worklist(sched.tech, "TECHNICIAN")).some((x: any) => x.accession === sched.accession), true);
  await rejectsCode(w.app.applyMpps(gw, { sopInstanceUid: "bad", status: "COMPLETED", accessionNumber: sched.accession, stationAet: "X" }), "MPPS_INVALID");
  await rejectsCode(w.app.applyMpps(gw, { sopInstanceUid: sop + "9", status: "COMPLETED", accessionNumber: "NOPE", stationAet: "X" }), "NOT_FOUND");
  const sop2 = "1.2.826.0.1.3680043.2.1125.2";
  assert.equal((await w.app.applyMpps(gw, { sopInstanceUid: sop2, status: "COMPLETED", accessionNumber: sched.accession, stationAet: "CT_ROOM_1" })).outcome, "IGNORED_STATE", "not started by a human: nothing completes");
  await w.app.startExam(sched.tech, sched.examId);
  assert.equal((await w.app.applyMpps(gw, { sopInstanceUid: sop + "3", status: "COMPLETED", accessionNumber: sched.accession, stationAet: "CT_ROOM_1" })).outcome, "APPLIED");
  assert.equal((await w.app.examDetail(adm, sched.examId)).state, "ACQUIRED"); assert.equal((await w.app.listCharges(adm)).length >= 1, true);
});
async function scheduledOnly(s: Site, hh: string) {
  const clinic = `clinic_${s.orgId}`; const doc = who.doctor(clinic);
  await w.app.provisionOrganization(who.kiorly(clinic), { id: clinic, name: clinic, orgCode: "CLN", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED" }).catch(() => undefined);
  const refId = `ref_${randomUUID().slice(0, 8)}`;
  const issued = await w.app.issueDigitalReferral(doc, { referralId: refId, patientKey: s.patientKey, source: "KIORLY_CLINIC", items: [{ itemId: "i1", modality: "CT", procedureCode: "CT-HEAD", bodyRegion: "HEAD" }], clinicalIndication: "synthetic", priority: "ROUTINE", expiresAt: "2027-03-01T00:00:00.000Z" });
  const recep = who.reception(s.orgId), tech = who.tech(s.orgId), rad = who.radiologist(s.orgId);
  await w.app.claim(recep, { reference: issued.secureReference, patientProof: `ok:${s.patientKey}` });
  const bk = await w.app.createBooking(recep, { serviceId: s.ctService, patientKey: s.patientKey, equipmentId: s.ct, ...slot(hh), referralId: refId, referralItemId: "i1" });
  await w.app.bookingEvent(recep, bk.bookingId, "confirm", `c:${bk.bookingId}`); await w.app.bookingEvent(recep, bk.bookingId, "check_in", `ci:${bk.bookingId}`);
  const ex = await w.app.createExam(recep, bk.bookingId); await w.app.confirmIdentity(recep, ex.examId, `ok:${s.patientKey}`);
  await w.app.screen(rad, ex.examId, { pregnancy: "NO" }, { decision: "CLEARED", reason: "synthetic screening reviewed by radiologist" });
  await w.app.scheduleOnEquipment(tech, ex.examId, s.ct);
  const detail = await w.app.examDetail(who.admin(s.orgId), ex.examId);
  return { examId: ex.examId, accession: detail.accession as string, tech };
}

test("KPIs: volume, turnaround, critical acknowledgement, utilisation, no-show", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "kpi" }); const adm = who.admin(s.orgId);
  const f = await fullFlow(w, s, { hh: "09" }); w.clock.t += 90 * 60_000; await w.app.releaseReport(f.rad, f.reportId);
  const cf = await w.app.raiseCritical(f.rad, f.reportId, { description: "pneumothorax (synthetic)", responsibleClinicianId: "dr-ref", channels: ["PUSH", "SMS"], chain: [{ level: 1, recipientUserId: "dr-ref", ackWithinMinutes: 15 }] });
  w.clock.t += 10 * 60_000; await w.app.acknowledgeCritical(who.doctor(s.orgId, { userId: "dr-ref" }), cf.findingId);
  const k = await w.app.kpis(adm, "2020-01-01", "2099-12-31");
  assert.equal(k.volume.find((v: any) => v.modality === "CT").exams, 1); assert.equal(k.turnaround.length, 1); assert.equal(Number(k.critical.avg_ack_minutes), 10); assert.equal(k.critical.unacknowledged, 0);
  assert.equal(k.utilisation.find((u: any) => u.equipment_id === s.ct).booked_minutes, 40, "30 minute slot plus the 10 minute machine turnaround");
  await rejectsCode(w.app.kpis(adm, "2027-02-01", "2027-01-01"), "DATE_INVALID"); await rejectsCode(w.app.kpis(who.reception(s.orgId), "2027-01-01", "2027-01-31"), "FORBIDDEN");
  assert.equal((await w.app.listCritical(adm))[0].acknowledged, true);
});

test("daily exam series for the dashboard: this centre only, local days (UTC converted first), real zeros, admin only", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "kpid" }); const adm = who.admin(s.orgId);
  const other = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "kpido" });
  await w.db.system((c) => c.query("update organizations set timezone='Asia/Karachi' where id=$1", [s.orgId])); // UTC+5, no daylight saving
  const a = await fullFlow(w, s, { hh: "09" }), b = await fullFlow(w, s, { hh: "10" }), o = await fullFlow(w, other, { hh: "09" });
  const DAY = 86_400_000, local = (t: number) => new Date(t + 5 * 3_600_000).toISOString().slice(0, 10);
  const todayLocal = local(Date.now());
  const at = (daysAgo: number, utcHour: number) => { const x = new Date(Date.now() - daysAgo * DAY); x.setUTCHours(utcHour, 0, 0, 0); return x; };
  // 20:00 UTC three days ago is 01:00 the next local day: it counts on the local day, not the UTC one
  const t1 = at(3, 20); await w.db.system((c) => c.query("update exams set created_at=$2 where id=$1", [a.examId, t1]));
  const t2 = at(20, 12); await w.db.system((c) => c.query("update exams set created_at=$2 where id=$1", [b.examId, t2])); // in the previous 14 days
  await w.db.system((c) => c.query("update exams set created_at=$2 where id=$1", [o.examId, t1])); // another centre: never counted here
  const r = await w.app.kpisDaily(adm, "14");
  assert.equal(r.days, 14); assert.equal(r.timezone, "Asia/Karachi");
  assert.equal(r.exams.length, 14); assert.equal(r.previous.length, 14); assert.equal(r.labels.length, 14);
  assert.equal(r.labels.at(-1), todayLocal);
  assert.equal(r.exams[r.labels.indexOf(local(t1.getTime()))], 1, "counted on its local day");
  assert.equal(r.exams.reduce((x: number, y: number) => x + y, 0), 1, "only this centre's exam in the last 14 days");
  assert.equal(r.previous.reduce((x: number, y: number) => x + y, 0), 1, "the older exam is in the period before");
  assert.ok(r.exams.filter((n: number) => n === 0).length >= 12, "quiet days are real zeros");
  assert.deepEqual(r.byModality, [{ modality: "CT", exams: 1 }]);
  assert.equal((await w.app.kpisDaily(adm, "3")).days, 7, "the window is kept between 7 and 30 days");
  await rejectsCode(w.app.kpisDaily(who.reception(s.orgId), "14"), "FORBIDDEN");
});

test("notifications: queued with the release, delivered by the worker, retried with backoff, dead-lettered, never sent inside the transaction", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ntf" }); const adm = who.admin(s.orgId);
  await w.app.notifyTick(); const f = await fullFlow(w, s, { hh: "09" }); const before = w.notify.sent.filter((x) => x.key.startsWith("rpt-ready")).length;
  w.notify.failAll = true; await w.app.releaseReport(f.rad, f.reportId); w.notify.failAll = false;
  assert.equal(w.notify.sent.filter((x) => x.key.startsWith("rpt-ready")).length, before, "not sent inside the release");
  assert.equal((await w.app.notificationStatus(adm)).counts[0].status, "PENDING");
  w.notify.failAll = true; assert.deepEqual(await w.app.notifyTick(), { sent: 0, failed: 1, dead: 0 });
  assert.deepEqual(await w.app.notifyTick(), { sent: 0, failed: 0, dead: 0 }, "backoff: not due yet");
  w.clock.t += 3 * 60_000; w.notify.failAll = false; assert.deepEqual(await w.app.notifyTick(), { sent: 1, failed: 0, dead: 0 });
  assert.equal(w.notify.sent.filter((x) => x.to === `pt-${s.patientKey}`).length, 1);
  // dead letter after repeated failure
  const s2 = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ntf2" }); const f2 = await fullFlow(w, s2, { hh: "09" }); await w.app.releaseReport(f2.rad, f2.reportId);
  w.notify.failAll = true; let dead = 0; for (let i = 0; i < 8 && !dead; i++) { w.clock.t += 2 * 3600_000; dead += (await w.app.notifyTick()).dead; } w.notify.failAll = false;
  assert.equal(dead, 1); assert.equal((await w.app.notificationStatus(who.admin(s2.orgId))).dead.length, 1);
  // opt-out per centre
  const s3 = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ntf3" }); await w.app.setConfig(who.admin(s3.orgId), "release_policy", { releaseRequiresPayment: false, peerReviewRequired: false, notifyPatient: false }, "opt out");
  const f3 = await fullFlow(w, s3, { hh: "09" }); await w.app.releaseReport(f3.rad, f3.reportId); assert.equal((await w.app.notificationStatus(who.admin(s3.orgId))).counts.length, 0);
});

test("appointment reminders are queued once for confirmed bookings in the next 24 hours", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "rem" }); await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US"], "walk-in US for the test");
  await fullFlow(w, s, { hh: "09", until: "acquired" }); // completed booking: no reminder
  const recep = who.reception(s.orgId); const t = slot("14");
  const bk = await w.app.createBooking(recep, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...t });
  await w.app.bookingEvent(recep, bk.bookingId, "confirm", `c:${bk.bookingId}`);
  w.clock.t = Date.parse("2027-01-11T00:00:00Z") + 3600_000;
  const first = await w.app.reminderTick(); assert.ok(first.queued >= 1); assert.equal((await w.app.reminderTick()).queued, 0);
});

test("onboarding through super-admin: one call creates a usable centre, gated flags stay off, duplicates and non-admins refused", async () => {
  const id = `onb_${randomUUID().slice(0, 6)}`; const A = who.kiorly(id);
  await rejectsCode(w.app.onboardOrganization(who.admin(id), { id, name: "x", orgCode: "ON1", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED", modalities: ["CT"] }), "FORBIDDEN");
  await rejectsCode(w.app.onboardOrganization(A, { id, name: "x", orgCode: "ON1", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED", modalities: ["NOPE" as any] }), "INVALID_ONBOARDING");
  const out = await w.app.onboardOrganization(A, { id, name: "Nile Imaging Centre", orgCode: "NIC", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED", modalities: ["XRAY", "US", "CT"], equipmentAe: { CT: "NILE_CT" } });
  assert.equal(out.services.length, 3); assert.deepEqual(out.flagsEnabled, []);
  const adm = who.admin(id); const cat = await w.app.catalog(adm); assert.equal(cat.services.length, 3); assert.equal(cat.equipment.find((e: any) => e.id.endsWith("_ct")).ae_title, "NILE_CT");
  const tpls = await w.app.listTemplates(adm); assert.equal(tpls.length, 6, "three modalities, English and Arabic"); assert.ok(tpls.some((t: any) => t.language === "ar" && /[؀-ۿ]/.test(t.findings)));
  const boot = await w.app.mobileBootstrap(who.radiologist(id)); assert.ok(boot.modules.some((m: any) => m.enabled), "GA: the base product is on without configuration"); assert.equal(boot.flags["radiology.kiorly_pay"], undefined, "gated flags stay off");
  await rejectsCode(w.app.onboardOrganization(A, { id, name: "x", orgCode: "ON2", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED", modalities: ["CT"] }), "DUPLICATE");
  const id2 = `onb_${randomUUID().slice(0, 6)}`;
  await rejectsCode(w.app.onboardOrganization(who.kiorly(id2), { id: id2, name: "Gate", orgCode: "GT1", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED", modalities: ["US"], enable: { flags: ["radiology.marketplace"], gateEvidence: {} } }), "LAUNCH_LOCKED_NEEDS_GATE_EVIDENCE");
});

test("catalogue and read models respect tenant and department scope", async () => {
  const a = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "scopeA" }); const b = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "scopeB" });
  const fa = await fullFlow(w, a, { hh: "09", until: "acquired" });
  assert.equal((await w.app.listExams(who.admin(b.orgId))).length, 0); assert.equal((await w.app.listExams(who.admin(a.orgId))).length, 1);
  await rejectsCode(w.app.examDetail(who.admin(b.orgId), fa.examId), "NOT_FOUND");
  await rejectsCode(w.app.examDetail(who.admin(a.orgId, { departmentIds: ["other-dept"] }), fa.examId), "DEPARTMENT_FORBIDDEN");
  assert.equal((await w.app.listBookings(who.reception(a.orgId), "2027-01-11")).length, 1);
  assert.equal((await w.app.listBookings(who.reception(a.orgId, { departmentIds: ["other"] }), "2027-01-11")).length, 0);
  const g = await w.app.opsGauges(); assert.equal(typeof g.outbox_pending, "number");
  void bytes;
});

test("demo seed: a usable centre with released, signed, draft, scheduled, booked and critical examples, created through the public API", async () => {
  const { seedDemo } = await import("../src/seed.ts");
  const id = `seed_${randomUUID().slice(0, 6)}`;
  const out = await seedDemo(w.app, { orgId: id, date: "2027-01-11", registerStudy: (uid, key) => w.pacs.registerStudyPatient(uid, key) });
  const adm = who.admin(id);
  const exams = await w.app.listExams(adm); assert.equal(exams.length, 5);
  const states = Object.fromEntries((await w.app.listBookings(who.reception(id), "2027-01-11")).map((b: any) => [b.id, b.state]));
  assert.equal(states[out.booked.bookingId], "CONFIRMED"); assert.equal(states[out.released.bookingId], "COMPLETED");
  const doc = (await w.app.sealedDocumentJson(who.radiologist(id, { userId: "dev-radiologist" }), out.released.reportId!)).document; assert.match(doc.findings, /Demo data/);
  assert.equal((await w.app.listCritical(adm)).length, 1); assert.equal((await w.app.listInvoices(adm)).length, 1);
  assert.equal((await w.app.listTemplates(adm)).length, 6);
  assert.ok(!JSON.stringify(out.patients).match(/\d{14}/), "no national-id-like numbers");
  await rejectsCode(seedDemo(w.app, { orgId: id, date: "2027-01-11" }), "DUPLICATE");
  const boot = await w.app.mobileBootstrap(who.radiologist(id)); assert.equal(boot.modules.find((m: any) => m.key === "radiology.schedule")!.enabled, true, "the demo centre is switched on");
});
