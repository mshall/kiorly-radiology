import { randomUUID } from "node:crypto";
import { integrity } from "@kiorly/radiology-domain";
import type { App } from "./app.ts";
import type { Principal } from "./auth.ts";

/**
 * Demo and training data for a centre. Synthetic people only (names and numbers are invented), never real patients. Runs through the public application API, so every rule applies.
 * Idempotent per `orgId`: a second run for the same id answers DUPLICATE from the first provisioning step and changes nothing.
 * The patient identity port must accept `ok:<patientKey>` proofs (the demo script supplies such a port; production never does).
 */
const NAMES = [["Mona Hassan", "1988-04-12"], ["Omar Fathy", "1975-09-30"], ["Salma Adel", "1996-01-22"], ["Youssef Nabil", "2003-06-05"], ["Hala Ibrahim", "1969-11-17"], ["Karim Mostafa", "1982-02-08"]] as const;
const dicomLike = (s: string) => { const b = new Uint8Array(140); b.set(new TextEncoder().encode("DICM"), 128); b.set(new TextEncoder().encode(s.slice(0, 8)), 132); return b; };

export async function seedDemo(app: App, o: { orgId: string; orgName?: string; orgCode?: string; date: string; registerStudy?: (uid: string, patientKey: string) => void }) {
  const kiorly: Principal = { userId: "kiorly-admin", orgId: o.orgId, role: "KIORLY_ADMIN", permissions: [], departmentIds: "*" };
  const onboarded = await app.onboardOrganization(kiorly, { id: o.orgId, name: o.orgName ?? "Demo Imaging Centre", orgCode: o.orgCode ?? "DEMO", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED", modalities: ["XRAY", "US", "CT"], equipmentAe: { CT: "DEMO_CT", XRAY: "DEMO_DX", US: "DEMO_US" }, releasePolicy: { releaseRequiresPayment: false, peerReviewRequired: false, notifyPatient: true, patientImages: false } });
  const P = (userId: string, perms: string[], extra: Partial<Principal> = {}): Principal => ({ userId, orgId: o.orgId, role: "STAFF", permissions: perms, departmentIds: "*", ...extra });
  const admin = P("demo-admin", ["radiology.view", "radiology.admin", "radiology.equipment.manage", "radiology.finance.view", "radiology.register"]);
  const recep = P("demo-reception", ["radiology.view", "radiology.register"], { clinicalRole: "RECEPTIONIST" });
  const tech = P("demo-tech", ["radiology.view", "radiology.acquire", "radiology.images.view", "radiology.register"], { clinicalRole: "RADIOGRAPHER", credentialStatus: "VERIFIED", qualifications: [] });
  const rad = P("dev-radiologist", ["radiology.view", "radiology.screen", "radiology.report", "radiology.sign", "radiology.release", "radiology.images.view", "radiology.acquire"], { clinicalRole: "RADIOLOGIST", credentialStatus: "VERIFIED", licenceExpiresAt: "2099-01-01T00:00:00.000Z" });
  await app.setConfig(kiorly, "walk_in_modalities", ["US", "XRAY"], "demo: walk-in for non-contrast, non-ionising work and plain X-ray");
  await app.setConfig(admin, "flags", { enabled: ["radiology.enabled"], gateEvidence: { "radiology.enabled": "DEMO-SEED" } }, "demo data: enable radiology for the demo centre");
  // S12: the demo radiologist's credentials (synthetic numbers), entered by one admin and verified by a second: signing reads this register
  const admin2 = { ...admin, userId: "demo-admin-2" }; const until = `${Number(o.date.slice(0, 4)) + 3}-12-31`;
  for (const kind of ["PROFESSIONAL_LICENCE", "SYNDICATE_REGISTRATION"]) { const cr = await app.addCredential(admin, { staffRef: rad.userId, kind, issuer: "Demo issuer (synthetic)", number: `DEMO-${kind}`, issuedOn: "2020-01-01", expiresOn: until }); await app.verifyCredential(admin2, cr.credentialId); }
  const patients: { key: string; name: string }[] = [];
  for (const [i, [name, dob]] of NAMES.entries()) { const r = await app.registerPatient(recep, { fullName: name, sex: "F" as const, dob, phone: `0100000${String(1000 + i)}` }); patients.push({ key: r.patientKey, name }); }
  const usSvc = onboarded.services.find((s) => s.endsWith("_us"))!, usEq = onboarded.equipment.find((s) => s.endsWith("_us"))!;
  const t = (hh: string, mm = "00") => { const s = new Date(`${o.date}T${hh}:${mm}:00.000Z`); return { start: s.toISOString(), end: new Date(s.getTime() + 30 * 60000).toISOString() }; };
  // 1) a fully released report (with an addendum started and left in draft): the reference example
  const doFlow = async (p: { key: string }, hh: string, until: "released" | "signed" | "draft" | "scheduled" | "booked") => {
    const bk = await app.createBooking(recep, { serviceId: usSvc, patientKey: p.key, equipmentId: usEq, ...t(hh) });
    await app.bookingEvent(recep, bk.bookingId, "confirm", `c:${bk.bookingId}`);
    if (until === "booked") return { bookingId: bk.bookingId };
    await app.bookingEvent(recep, bk.bookingId, "check_in", `ci:${bk.bookingId}`);
    const ex = await app.createExam(recep, bk.bookingId); await app.confirmIdentity(recep, ex.examId, `ok:${p.key}`);
    await app.screen(rad, ex.examId, {}, { decision: "CLEARED", reason: "demo: no contraindication for ultrasound" });
    await app.scheduleOnEquipment(tech, ex.examId, usEq);
    if (until === "scheduled") return { bookingId: bk.bookingId, examId: ex.examId };
    await app.startExam(tech, ex.examId); await app.completeAcquisition(tech, ex.examId, "COMPLETE");
    const study = `1.2.826.0.1.3680043.8.498.${Math.floor(Math.random() * 1e9)}`; o.registerStudy?.(study, p.key); const bytes = dicomLike("DEMO");
    await app.ingestStudy(tech, ex.examId, { studyInstanceUid: study, seriesInstanceUid: `${study}.1`, instances: [{ sopInstanceUid: `${study}.1.1`, bytes, declaredSha256: integrity(bytes) }] });
    await app.qualityControl(tech, ex.examId, true);
    const rep = await app.assignReport(rad, ex.examId, rad.userId);
    if (until === "draft") return { bookingId: bk.bookingId, examId: ex.examId, reportId: rep.reportId };
    await app.saveReportDraft(rad, rep.reportId, { language: "en", technique: "Real-time grayscale and colour Doppler of the upper abdomen.", findings: "Liver, gallbladder, spleen, pancreas and both kidneys are normal in size and echotexture. No free fluid. (Demo data.)", impression: "Normal abdominal ultrasound. (Demo data.)" });
    await app.signReport(rad, rep.reportId);
    if (until === "signed") return { bookingId: bk.bookingId, examId: ex.examId, reportId: rep.reportId };
    await app.releaseReport(rad, rep.reportId); await app.issueInvoice(admin, bk.bookingId);
    return { bookingId: bk.bookingId, examId: ex.examId, reportId: rep.reportId };
  };
  const released = await doFlow(patients[0]!, "08", "released");
  const signed = await doFlow(patients[1]!, "09", "signed");
  const draft = await doFlow(patients[2]!, "10", "draft");
  const scheduled = await doFlow(patients[3]!, "11", "scheduled");
  const booked = await doFlow(patients[4]!, "12", "booked");
  const crit = await doFlow(patients[5]!, "13", "signed");
  await app.raiseCritical(rad, crit.reportId!, { description: "Demo: unexpected free fluid, urgent clinical review advised.", responsibleClinicianId: "demo-referrer", channels: ["PUSH", "SMS"], chain: [{ level: 1, recipientUserId: "demo-referrer", ackWithinMinutes: 15 }, { level: 2, recipientUserId: "demo-lead", ackWithinMinutes: 30 }] });
  return { ...onboarded, patients, released, signed, draft, scheduled, booked, critical: crit, id: randomUUID() };
}
