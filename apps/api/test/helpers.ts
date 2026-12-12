import pg from "pg";
import { randomUUID } from "node:crypto";
import { HmacAttestor, SimulatedPacs, integrity } from "@kiorly/radiology-domain";
import type { PatientPort, PayPort, NotificationPort } from "@kiorly/radiology-domain";
import { Db } from "../src/db.ts";
import { TokenService } from "../src/auth.ts";
import type { Principal } from "../src/auth.ts";
import { buildApp } from "../src/app.ts";
import type { App } from "../src/app.ts";

const ADMIN_URL = process.env.RM_TEST_ADMIN_URL ?? "postgres://postgres:postgres@localhost:5433/postgres";
const TEST_DB = "kiorly_radiology_test";
export const T0 = "2027-01-10T08:00:00.000Z";

export interface World {
  db: Db; app: App; tokens: TokenService; pacs: SimulatedPacs; clock: { t: number }; now: () => string;
  pay: PayPort & { failNext: boolean; charges: string[]; refunds: number[] };
  notify: NotificationPort & { sent: { key: string; to: string; channel: string }[]; failChannels: Set<string>; failAll: boolean };
  patients: PatientPort;
  attestor: HmacAttestor; imageSecret: string;
  close(): Promise<void>;
}

/** Fresh database per test file: dropped and recreated, migrated from the real migration files. */
export async function createWorld(extra?: (db: Db) => Partial<import("../src/deps.ts").Deps>): Promise<World> {
  const admin = new pg.Client({ connectionString: ADMIN_URL }); await admin.connect();
  const name = `${TEST_DB}_${process.pid}_${Math.floor(Math.random() * 1e6)}`;
  await admin.query(`create database ${name}`); await admin.end();
  const db = new Db(ADMIN_URL.replace(/\/[^/]*$/, `/${name}`));
  await db.migrate();
  const clock = { t: Date.parse(T0) }; const now = () => new Date(clock.t).toISOString();
  const pacs = new SimulatedPacs();
  const tokens = new TokenService("t".repeat(40)); const attestor = new HmacAttestor("a".repeat(40)); const imageSecret = "i".repeat(40);
  const pay = { failNext: false, charges: [] as string[], refunds: [] as number[],
    async createCharge(i: { idempotencyKey: string }) { if (pay.failNext) { pay.failNext = false; throw new Error("psp down"); } if (!pay.charges.includes(i.idempotencyKey)) pay.charges.push(i.idempotencyKey); return { chargeId: `ch_${i.idempotencyKey}` }; },
    async refund(i: { amountMinor: number }) { pay.refunds.push(i.amountMinor); return { refundId: `rf_${pay.refunds.length}` }; } };
  const notify = { sent: [] as { key: string; to: string; channel: string }[], failChannels: new Set<string>(), failAll: false,
    async send(i: { idempotencyKey: string; recipientUserId: string; channel: string }) { if (notify.failAll || notify.failChannels.has(i.channel)) throw new Error("provider down"); notify.sent.push({ key: i.idempotencyKey, to: i.recipientUserId, channel: i.channel }); return { delivered: true }; } };
  const patients: PatientPort = { async confirmIdentity(key, proof) { return proof === `ok:${key}`; }, async findDuplicates() { return []; } };
  const app = buildApp({ db, attestor, pacs, patients, pay, notify, tokens, imageSecret, now, identityKey: "synthetic-identity-key-0123456789", ...(extra ? extra(db) : {}) });
  return { db, app, tokens, pacs, clock, now, pay, notify, patients, attestor, imageSecret, async close() { await db.close(); const a = new pg.Client({ connectionString: ADMIN_URL }); await a.connect(); await a.query(`drop database if exists ${name} with (force)`); await a.end(); } };
}

const RECEPTION = ["radiology.view", "radiology.register"];
const TECH = ["radiology.view", "radiology.acquire", "radiology.images.view", "radiology.register"];
const RADIOLOGIST = ["radiology.view", "radiology.screen", "radiology.report", "radiology.sign", "radiology.release", "radiology.images.view", "radiology.acquire"];
const ADMIN = ["radiology.view", "radiology.admin", "radiology.equipment.manage", "radiology.finance.view", "radiology.register"];
const base = (orgId: string, userId: string, o: Partial<Principal>): Principal => ({ userId, orgId, role: "STAFF", permissions: [], departmentIds: "*", ...o });
export const who = {
  reception: (orgId: string, o: Partial<Principal> = {}) => base(orgId, "recep-1", { permissions: RECEPTION, clinicalRole: "RECEPTIONIST", ...o }),
  tech: (orgId: string, o: Partial<Principal> = {}) => base(orgId, "tech-1", { permissions: TECH, clinicalRole: "RADIOGRAPHER", credentialStatus: "VERIFIED", qualifications: ["CT_OPERATOR"], ...o }),
  radiologist: (orgId: string, o: Partial<Principal> = {}) => base(orgId, "rad-1", { permissions: RADIOLOGIST, clinicalRole: "RADIOLOGIST", credentialStatus: "VERIFIED", licenceExpiresAt: "2030-01-01T00:00:00.000Z", ...o }),
  admin: (orgId: string, o: Partial<Principal> = {}) => base(orgId, "admin-1", { permissions: ADMIN, ...o }),
  kiorly: (orgId: string) => base(orgId, "kiorly-admin", { role: "KIORLY_ADMIN", permissions: [] }),
  doctor: (orgId: string, o: Partial<Principal> = {}) => base(orgId, "dr-ref", { permissions: ["radiology.referral.issue"], credentialStatus: "VERIFIED", ...o }),
  patient: (orgId: string, patientKey: string) => base(orgId, `pt-${patientKey}`, { role: "PATIENT", patientKey, permissions: [] }),
};

export interface Site { orgId: string; branchId: string; deptId: string; ctService: string; usService: string; ct: string; us: string; patientKey: string }

/** Builds a complete tenant through the real API. `connected` toggles the Kiorly dimension, `structure` the organisation dimension. */
export async function buildSite(w: World, o: { structure: "INDEPENDENT_ORGANIZATION" | "INTEGRATED_DEPARTMENT"; connected: boolean; label?: string }): Promise<Site> {
  const id = `${o.label ?? "org"}_${randomUUID().slice(0, 8)}`; const code = id.replace(/[^a-z0-9]/gi, "").slice(-5).toUpperCase().padStart(3, "X");
  const A = who.kiorly(id), adm = who.admin(id);
  await w.app.provisionOrganization(A, { id, name: id, orgCode: code, structure: o.structure, kiorex: o.connected ? "CONNECTED" : "DISCONNECTED", hostVerticals: o.structure === "INTEGRATED_DEPARTMENT" ? ["clinic", "pharmacy"] : [] });
  const s: Site = { orgId: id, branchId: `${id}_b`, deptId: `${id}_d`, ctService: `${id}_ct`, usService: `${id}_us`, ct: `${id}_ctm`, us: `${id}_usm`, patientKey: "" };
  await w.app.addBranch(adm, { id: s.branchId, name: "Main" });
  await w.app.addDepartment(adm, { id: s.deptId, branchId: s.branchId, type: "radiology", name: "Radiology" });
  await w.app.addService(adm, { id: s.ctService, departmentId: s.deptId, modality: "CT", code: "CT-HEAD", nameEn: "CT head", priceMinor: 120000 });
  await w.app.addService(adm, { id: s.usService, departmentId: s.deptId, modality: "US", code: "US-ABD", nameEn: "Abdominal ultrasound", priceMinor: 40000 });
  await w.app.addEquipment(adm, { id: s.ct, branchId: s.branchId, name: "CT 1", modalities: ["CT"], requiredQualification: "CT_OPERATOR", turnaroundMinutes: 10 });
  await w.app.addEquipment(adm, { id: s.us, branchId: s.branchId, name: "US 1", modalities: ["US"] });
  await w.app.setConfig(A, "entitlements", ["radiology.access", "radiology.marketplace"], "subscription granted (synthetic)");
  await w.app.setConfig({ ...adm, role: "KIORLY_ADMIN" }, "flags", { enabled: ["radiology.enabled", "radiology.marketplace"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" } }, "enable for test");
  await w.app.setConfig(adm, "release_policy", { releaseRequiresPayment: false, peerReviewRequired: false }, "defaults");
  if (o.connected) for (const [level, lid] of [["organization", id], ["branch", s.branchId], ["department", s.deptId], ["service", s.ctService], ["service", s.usService]] as const) await w.app.setMarketplaceSwitch(adm, level, lid, true, "connect");
  const pt = await w.app.registerPatient(who.reception(id), { fullName: "Synthetic Patient", sex: "F" as const, dob: "1990-01-01", phone: `0100${Math.floor(Math.random() * 1e7)}` });
  s.patientKey = pt.patientKey;
  // S12: signing and rule approval are decided by the credential register; the standard test signers hold verified, in-date credentials
  for (const u of ["rad-1", "rad-2", "rad-9", "checker-1", "checker-2", "checker-3"]) await credentialFor(w, id, u);
  return s;
}

/** Verified licence and syndicate registration for a staff member, as two different admins entered and checked them (synthetic). */
export async function credentialFor(w: World, orgId: string, staffRef: string, o: { expiresOn?: string; status?: string; kinds?: string[] } = {}) {
  for (const kind of o.kinds ?? ["PROFESSIONAL_LICENCE", "SYNDICATE_REGISTRATION"]) await w.db.system((c) => c.query("insert into staff_credentials(org_id,id,staff_ref,kind,issuer,number,issued_on,expires_on,status,verified_by,verified_at,created_by) values($1,$2,$3,$4,'Synthetic issuer',$5,'2020-01-01',$6,$7,'admin-2',now(),'admin-1')",
    [orgId, `cred_${randomUUID().slice(0, 10)}`, staffRef, kind, `SYN-${randomUUID().slice(0, 6)}`, o.expiresOn ?? "2030-01-01", o.status ?? "VERIFIED"]));
}

export const bytes = (s: string) => new TextEncoder().encode(s);
export const dicomLike = (s: string) => { const b = new Uint8Array(140); b.set(bytes("DICM"), 128); b.set(bytes(s.slice(0, 8)), 132); return b; };
export { integrity };
export const slot = (hh: string, mm = "00", len = 30) => { const s = new Date(`2027-01-11T${hh}:${mm}:00.000Z`); return { start: s.toISOString(), end: new Date(s.getTime() + len * 60000).toISOString() }; };

/** Runs one complete, valid clinical flow with the doctor's digital referral. Returns ids for further assertions. */
export async function fullFlow(w: World, s: Site, o: { hh?: string; until?: "acquired" } = {}): Promise<any> {
  const clinic = `clinic_${s.orgId}`; const doc = who.doctor(clinic);
  await w.app.provisionOrganization(who.kiorly(clinic), { id: clinic, name: clinic, orgCode: "CLN", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED" }).catch(() => undefined);
  const refId = `ref_${randomUUID().slice(0, 8)}`;
  const issued = await w.app.issueDigitalReferral(doc, { referralId: refId, patientKey: s.patientKey, source: "KIORLY_CLINIC", items: [{ itemId: "i1", modality: "CT", procedureCode: "CT-HEAD", bodyRegion: "HEAD" }], clinicalIndication: "synthetic", priority: "ROUTINE", expiresAt: "2027-03-01T00:00:00.000Z" });
  const recep = who.reception(s.orgId), tech = who.tech(s.orgId), rad = who.radiologist(s.orgId);
  await w.app.claim(recep, { reference: issued.secureReference, patientProof: `ok:${s.patientKey}` });
  const t = slot(o.hh ?? "09");
  const bk = await w.app.createBooking(recep, { serviceId: s.ctService, patientKey: s.patientKey, equipmentId: s.ct, ...t, referralId: refId, referralItemId: "i1" });
  await w.app.bookingEvent(recep, bk.bookingId, "confirm", `c:${bk.bookingId}`);
  await w.app.bookingEvent(recep, bk.bookingId, "check_in", `ci:${bk.bookingId}`);
  const ex = await w.app.createExam(recep, bk.bookingId);
  await w.app.confirmIdentity(recep, ex.examId, `ok:${s.patientKey}`);
  await w.app.screen(rad, ex.examId, { pregnancy: "NO" }, { decision: "CLEARED", reason: "synthetic screening reviewed by radiologist" });
  await w.app.scheduleOnEquipment(tech, ex.examId, s.ct);
  await w.app.startExam(tech, ex.examId);
  await w.app.completeAcquisition(tech, ex.examId, "COMPLETE");
  if (o.until === "acquired") return { refId, bookingId: bk.bookingId, examId: ex.examId, recep, tech, rad };
  const bytesA = dicomLike("AAAA"); const study = `1.2.${randomUUID().slice(0, 6)}`;
  w.pacs.registerStudyPatient(study, s.patientKey);
  const ing = await w.app.ingestStudy(tech, ex.examId, { studyInstanceUid: study, seriesInstanceUid: `${study}.1`, instances: [{ sopInstanceUid: `${study}.1.1`, bytes: bytesA, declaredSha256: integrity(bytesA) }] });
  await w.app.qualityControl(tech, ex.examId, true);
  const rep = await w.app.assignReport(rad, ex.examId, rad.userId);
  await w.app.saveReportDraft(rad, rep.reportId, { language: "en", technique: "synthetic", findings: "no acute abnormality (synthetic)", impression: "normal (synthetic)" });
  await w.app.signReport(rad, rep.reportId);
  return { refId, secureReference: issued.secureReference, bookingId: bk.bookingId, examId: ex.examId, reportId: rep.reportId, studyUid: study, ingest: ing, recep, tech, rad };
}

import assert from "node:assert/strict";
process.env.KX_CONTRACT_STRICT ??= "1"; // every emitted event is validated against @kiorly/contracts in the tests (src/outbox.ts)
/** Asserts a promise rejects with a DomainError of the given code. */
export async function rejectsCode(p: Promise<unknown>, code: string): Promise<Record<string, unknown>> {
  try { await p; } catch (e) { assert.equal((e as { code?: string }).code, code, `expected ${code}, got ${(e as Error).message}`); return e as Record<string, unknown>; }
  assert.fail(`expected rejection with ${code}`);
}

/** Runs the flow up to an open draft: images ingested, QC passed, report assigned to the radiologist, content empty. */
export async function draftFlow(w: World, s: Site, hh: string) {
  const f = await fullFlow(w, s, { hh, until: "acquired" });
  const b = dicomLike("BBBB"); const study = `1.2.${randomUUID().slice(0, 6)}`; w.pacs.registerStudyPatient(study, s.patientKey);
  await w.app.ingestStudy(f.tech, f.examId, { studyInstanceUid: study, seriesInstanceUid: `${study}.1`, instances: [{ sopInstanceUid: `${study}.1.1`, bytes: b, declaredSha256: integrity(b) }] });
  await w.app.qualityControl(f.tech, f.examId, true);
  const rep = await w.app.assignReport(f.rad, f.examId, f.rad.userId);
  return { ...f, reportId: rep.reportId as string, studyUid: study };
}

/** Browser tests: open a workspace tab the way a person does (on a phone the side navigation is a drawer behind the menu button). */
export async function openTab(page: any, name: string): Promise<void> {
  if (await page.isVisible("#menubtn") && (await page.getAttribute("#menubtn", "aria-expanded")) !== "true") await page.click("#menubtn");
  await page.click(`[data-tab="${name}"]`);
}
/** Browser tests: the staff web follows the theme the person chose (saved), never the operating system; "dark" contexts save that choice first. */
export async function chooseTheme(context: any, scheme: string | undefined): Promise<void> {
  await context.addInitScript((s: string) => { try { localStorage.setItem("rm_theme", s === "dark" ? "dark" : "light"); } catch { /* storage blocked */ } }, scheme ?? "light");
}
