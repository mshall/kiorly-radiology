// R04 protocolling and R03 dose tracking on a private database: a CT the centre protocols cannot start without an approved protocol from its library;
// a change needs a reason and keeps history; a contrast protocol on an exam screened without contrast facts is flagged. Dose reports from the console or
// the gateway are kept once per source, checked against the physicist's levels (service level before modality level), and alerts are reviewed with a note.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildSite, createWorld, rejectsCode, slot, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "dose" }); });
after(async () => { await w?.close(); });

async function scheduledCt(hh: string) {
  const clinic = `clinic_${S.orgId}`; const doc = who.doctor(clinic);
  await w.app.provisionOrganization(who.kiorly(clinic), { id: clinic, name: clinic, orgCode: "CLN", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED" }).catch(() => undefined);
  const refId = `ref_${randomUUID().slice(0, 8)}`;
  const issued = await w.app.issueDigitalReferral(doc, { referralId: refId, patientKey: S.patientKey, source: "KIORLY_CLINIC", items: [{ itemId: "i1", modality: "CT", procedureCode: "CT-HEAD", bodyRegion: "HEAD" }], clinicalIndication: "synthetic", priority: "ROUTINE", expiresAt: "2027-03-01T00:00:00.000Z" });
  const recep = who.reception(S.orgId), tech = who.tech(S.orgId), rad = who.radiologist(S.orgId);
  await w.app.claim(recep, { reference: issued.secureReference, patientProof: `ok:${S.patientKey}` });
  const bk = await w.app.createBooking(recep, { serviceId: S.ctService, patientKey: S.patientKey, equipmentId: S.ct, ...slot(hh), referralId: refId, referralItemId: "i1" });
  await w.app.bookingEvent(recep, bk.bookingId, "confirm", `c:${bk.bookingId}`); await w.app.bookingEvent(recep, bk.bookingId, "check_in", `ci:${bk.bookingId}`);
  const ex = await w.app.createExam(recep, bk.bookingId);
  await w.app.confirmIdentity(recep, ex.examId, `ok:${S.patientKey}`);
  await w.app.screen(rad, ex.examId, { pregnancy: "NO" }, { decision: "CLEARED", reason: "synthetic screening reviewed by radiologist" });
  await w.app.scheduleOnEquipment(tech, ex.examId, S.ct);
  return ex.examId as string;
}

test("config checks: protocols need both names and a library entry per required modality; reference levels need the physicist and a basis", async () => {
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "protocols" as never, { required: ["MR"], library: [] }, "x"), "INVALID_CONFIG");
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "protocols" as never, { required: [], library: [{ code: "CT1", modality: "CT", name: { en: "Head" }, contrast: false }] }, "x"), "INVALID_CONFIG");
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "dose_reference_levels" as never, [{ modality: "CT", metric: "DLP", level: 1000 }], "x"), "INVALID_CONFIG");
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "dose_reference_levels" as never, [{ modality: "CT", metric: "DOSE", level: 1, setBy: "p", basis: "b" }], "x"), "INVALID_CONFIG");
});

test("R04: no protocol, no start; the radiologist approves from the library, a change needs a reason; contrast without contrast screening is flagged", async () => {
  await w.app.setConfig(who.admin(S.orgId), "protocols" as never, { required: ["CT"], library: [
    { code: "CT-HEAD-PLAIN", modality: "CT", name: { en: "CT head without contrast", ar: "أشعة مقطعية للرأس بدون صبغة" }, contrast: false },
    { code: "CT-HEAD-CON", modality: "CT", name: { en: "CT head with contrast", ar: "أشعة مقطعية للرأس بالصبغة" }, contrast: true }] }, "centre protocol library");
  const examId = await scheduledCt("09");
  const e = await rejectsCode(w.app.startExam(who.tech(S.orgId), examId), "CANNOT_START"); assert.match(String(e.message), /PROTOCOL_NOT_APPROVED/);
  const wl = await w.app.protocolWorklist(who.radiologist(S.orgId)); const item = wl.items.find((i: any) => i.examId === examId)!; assert.equal(item.choices.length, 2);
  await rejectsCode(w.app.protocolWorklist(who.tech(S.orgId)), "FORBIDDEN");
  await rejectsCode(w.app.setProtocol(who.radiologist(S.orgId), examId, { protocolCode: "MR-BRAIN" }), "UNKNOWN_PROTOCOL");
  const a = await w.app.setProtocol(who.radiologist(S.orgId), examId, { protocolCode: "CT-HEAD-PLAIN" }); assert.equal(a.contrastScreeningRequired, false);
  await rejectsCode(w.app.setProtocol(who.radiologist(S.orgId), examId, { protocolCode: "CT-HEAD-CON" }), "REASON_REQUIRED");
  const b = await w.app.setProtocol(who.radiologist(S.orgId), examId, { protocolCode: "CT-HEAD-CON", reason: "history of malignancy: contrast needed" });
  assert.equal(b.contrastScreeningRequired, true); assert.equal(b.changes, 1);
  assert.ok(!(await w.app.protocolWorklist(who.radiologist(S.orgId))).items.some((i: any) => i.examId === examId));
  assert.equal((await w.app.examProtocol(who.tech(S.orgId), examId)).protocol?.protocolCode, "CT-HEAD-CON");
  await w.app.startExam(who.tech(S.orgId), examId);
  await rejectsCode(w.app.setProtocol(who.radiologist(S.orgId), examId, { protocolCode: "CT-HEAD-PLAIN", reason: "too late" }), "INVALID_TRANSITION");
});

test("R03: dose kept once per source, service level before modality level, alert reviewed by the physicist; cumulative record; no level = no alert", async () => {
  const examId = (await w.db.system((c) => c.query("select id from exams where org_id=$1 and state='IN_PROGRESS' limit 1", [S.orgId]))).rows[0].id as string;
  await rejectsCode(w.app.recordDose(who.tech(S.orgId), examId, { source: "CONSOLE" }), "INVALID_INPUT");
  const none = await w.app.recordDose(who.tech(S.orgId), examId, { source: "CONSOLE", ctdiVolMgy: 80, dlpMgyCm: 1400 }); assert.deepEqual(none.alerts, [], "no levels set: nothing flagged");
  await rejectsCode(w.app.recordDose(who.tech(S.orgId), examId, { source: "CONSOLE", dlpMgyCm: 1 }), "DUPLICATE");
  await w.app.setConfig(who.admin(S.orgId), "dose_reference_levels" as never, [
    { modality: "CT", metric: "DLP", level: 2000, setBy: "physicist-1", basis: "synthetic local survey" },
    { modality: "CT", serviceCode: "CT-HEAD", metric: "DLP", level: 1000, setBy: "physicist-1", basis: "synthetic national DRL" },
    { modality: "CT", serviceCode: "CT-HEAD", metric: "CTDIVOL", level: 60, setBy: "physicist-1", basis: "synthetic national DRL" }], "physicist levels");
  await rejectsCode(w.app.recordDose(who.reception(S.orgId), examId, { source: "RDSR", dlpMgyCm: 1 }), "FORBIDDEN");
  const gw = { ...who.tech(S.orgId), userId: "edge-gw", permissions: ["radiology.gateway"] };
  const r = await w.app.recordDose(gw as never, examId, { source: "RDSR", ctdiVolMgy: 55, dlpMgyCm: 1200 });
  assert.deepEqual(r.alerts, [{ metric: "DLP", value: 1200, level: 1000 }], "the CT head level (1000), not the CT level (2000); CTDIvol 55 under 60");
  const open = (await w.app.doseAlerts(who.admin(S.orgId), { state: "OPEN" })).alerts; assert.equal(open.length, 1); assert.equal(open[0]!.levelSetBy, "physicist-1");
  await rejectsCode(w.app.reviewDoseAlert(who.tech(S.orgId), open[0]!.id, { note: "ok" }), "FORBIDDEN");
  await rejectsCode(w.app.reviewDoseAlert(who.admin(S.orgId), open[0]!.id, {}), "REASON_REQUIRED");
  await w.app.reviewDoseAlert(who.admin(S.orgId), open[0]!.id, { note: "large patient, repeat series justified; protocol review booked" });
  const cum = await w.app.patientDose(who.admin(S.orgId), S.patientKey); const ct = cum.byModality.find((m: any) => m.modality === "CT")!;
  assert.equal(ct.exams, 1); assert.equal(ct.sumDlpMgyCm, 2600); assert.equal(cum.effectiveDose, null);
});
