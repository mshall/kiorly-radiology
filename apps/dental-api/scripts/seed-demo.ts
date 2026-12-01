/**
 * Demo data for a TEST environment: one synthetic dental clinic with chairs, a fee schedule, patients, charts, plans, visits, invoices and a lab order.
 * Every value is invented. Refuses to run in production. The consent forms are approved here only so the demo can be clicked through; the review reference says so.
 *   DATABASE_URL=postgres://... KD_TOKEN_SECRET=<32+ chars> node scripts/seed-demo.ts
 */
import { Db } from "../src/db.ts";
import { TokenService } from "../src/auth.ts";
import { buildApp } from "../src/app.ts";
import type { Principal } from "../src/auth.ts";

if (process.env.NODE_ENV === "production") throw new Error("the demo seed never runs in production");
const db = new Db(process.env.DATABASE_URL ?? ""); await db.migrate();
const now = () => new Date().toISOString();
const app = buildApp({ db, tokens: new TokenService(process.env.KD_TOKEN_SECRET), imaging: { async requestReferral(i) { return { referralRef: `demo-${i.referralId}` }; } }, now, kiorexReachable: () => true });
const ORG = process.env.KD_DEMO_ORG ?? "demo-dental";
const P = (userId: string, permissions: string[], o: Partial<Principal> = {}): Principal => ({ userId, orgId: ORG, role: "STAFF", permissions, ...o });
const K: Principal = { userId: "kiorly-admin", orgId: "platform", role: "KIORLY_ADMIN", permissions: [] };
const dentist = P("dr-demo", ["dental.view", "dental.chart", "dental.sign", "dental.plan", "dental.treat", "dental.imaging.request", "dental.billing.view", "dental.prescribe", "dental.front_desk", "dental.lab.manage"], { credentialStatus: "VERIFIED" });
const admin = P("admin-demo", ["dental.view", "dental.admin", "dental.billing.view", "dental.billing.manage", "dental.front_desk", "dental.consent.manage", "dental.sterilization.manage", "dental.lab.manage", "dental.assist"]);
let n = 0; const k = (s: string) => `seed-${ORG}-${s}-${++n}`.padEnd(12, "x");
const once = async <T>(f: () => Promise<T>): Promise<T | undefined> => { try { return await f(); } catch (e) { const c = (e as { code?: string }).code; if (["DUPLICATE", "VERSION_CONFLICT", "INVALID_TRANSITION", "TERMINAL_STATE", "SIGNED_IMMUTABLE"].includes(c ?? "")) return undefined; throw e; } };

await once(() => app.onboard(K, { id: ORG, name: "Nile Smile Dental (demo)", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED", gateEvidence: "DEMO-ONLY-NOT-A-GATE", entitlements: ["dental.access", "dental.specialties", "dental.lab_work_orders"] }, k("onb")));
for (const [id, label] of [["chair-1", "Chair 1"], ["chair-2", "Chair 2"], ["chair-3", "Surgery"]]) await once(() => app.chairCreate(admin, { chairId: id, branchId: "main", label: label! }, k("chair")));
await once(() => app.eqCreate(admin, { equipmentId: "autoclave-1", branchId: "main", kind: "AUTOCLAVE", serial: "DEMO-0001" }, k("eq")));
await app.setConfig(admin, { layer: "ORGANIZATION", value: { sterilization: { approvedBy: "DEMO officer (not a real approval)", programs: { P134: { minTemperatureC: 134, minHoldMinutes: 4 } }, requireChemicalIndicator: true, requireBiPassBeforeRelease: false, packShelfLifeDays: 30 } }, reason: "demo policy, not approved by anyone" }, k("cfg"));
await app.feeSet(admin, { currency: "EGP", pricesMinor: { "KD-EXAM": 30000, "KD-SCALE": 50000, "KD-FILL-COMP": 80000, "KD-RCT": 250000, "KD-CROWN": 400000, "KD-EXTRACT": 60000, "KD-FLUOR": 20000 }, reason: "demo prices, invented" }, k("fee"));
await once(() => app.tplSeed(admin, {}, k("tpl")));
const tpls = (await app.tplList(admin, {})).templates; for (const t of tpls) if (t.template.status === "DRAFT") await once(() => app.tplApprove(admin, { templateId: t.id, legalReviewRef: "DEMO-DATA-NOT-A-LEGAL-REVIEW" }, k("appr")));
const gen = tpls.find((t) => t.template.kind === "GENERAL_TREATMENT")!.id;
const people = [["p-001", "1985-03-12", "ليلى حسن (تجريبي)", "ar"], ["p-002", "1972-11-02", "Omar Demo", "en"], ["p-003", "2016-06-20", "طفل تجريبي", "ar"], ["p-004", "1999-01-30", "منى تجريبية", "ar"], ["p-005", "1960-07-07", "Sample Patient", "en"]] as const;
for (const [ref, dob, name, loc] of people) await once(() => app.registerPatient(admin, { patientRef: ref, dob, profile: { fullName: name, phone: "+2010000000" + ref.slice(-2), locale: loc, messagingOptIn: ref !== "p-004", allergies: ref === "p-002" ? ["penicillin"] : [], conditions: ref === "p-005" ? ["hypertension"] : [], medications: [], anticoagulant: ref === "p-005" } }, k("pt")));
// charting, a plan accepted with consent, two visits, an invoice, a lab order
await once(() => app.startExam(dentist, { examId: "ex-demo-1", patientRef: "p-001", dentition: "PERMANENT" }, k("ex")));
for (const [t, f] of [[16, [{ condition: "CARIES", surfaces: ["O", "M"] }]], [26, [{ condition: "RESTORATION", surfaces: ["O"], material: "COMPOSITE" }]], [36, [{ condition: "MISSING" }]], [46, [{ condition: "CROWN", material: "ZIRCONIA" }]]] as const) await once(() => app.chart(dentist, { examId: "ex-demo-1", tooth: t, findings: f }, k("ch")));
await once(() => app.sign(dentist, { examId: "ex-demo-1" }, k("sg")));
await once(() => app.plans.draft(dentist, { planId: "plan-demo-1", patientRef: "p-001", items: [{ id: "i1", procedureCode: "KD-EXAM", phase: 1 }, { id: "i2", procedureCode: "KD-FILL-COMP", phase: 1, tooth: 16, surfaces: ["O", "M"] }, { id: "i3", procedureCode: "KD-CROWN", phase: 2, tooth: 46, dependsOn: ["i2"] }] }, k("pl")));
await once(() => app.plans.present(dentist, { planId: "plan-demo-1" }, k("pr")));
await once(() => app.csSign(dentist, { consentId: "cons-demo-1", patientRef: "p-001", templateId: gen, by: "PATIENT", signerName: "ليلى حسن (تجريبي)", method: "TYPED", signature: "ليلى حسن", locale: "ar" }, k("cs")));
await once(() => app.plans.accept(dentist, { planId: "plan-demo-1", by: "PATIENT", consentRef: "cons-demo-1" }, k("ac")));
const day = new Date(); day.setUTCHours(9, 0, 0, 0);
for (const [i, ref, chair, reason] of [[0, "p-001", "chair-1", "حشو"], [1, "p-002", "chair-2", "Check-up"], [3, "p-003", "chair-1", "فحص أطفال"], [5, "p-004", "chair-2", "تنظيف"]] as const) await once(() => app.apptBook(admin, { appointmentId: `ap-demo-${i}`, patientRef: ref, chairId: chair, dentistId: "dr-demo", reason, start: new Date(day.getTime() + i * 3_600_000).toISOString(), end: new Date(day.getTime() + i * 3_600_000 + 1_800_000).toISOString() }, k("ap")));
await once(() => app.recallOpen(admin, { recallId: "rc-demo-1", patientRef: "p-005", kind: "PERIO_MAINTENANCE", dueOn: new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10) }, k("rc")));
await once(() => app.invDraft(admin, { invoiceId: "inv-demo-1", patientRef: "p-001", planId: "plan-demo-1", itemIds: ["i1"] }, k("inv")));
await once(() => app.invIssue(admin, { invoiceId: "inv-demo-1" }, k("iss")));
await once(() => app.woDraft(dentist, { workOrderId: "wo-demo-1", patientRef: "p-001", vendor: { kind: "EXTERNAL", vendorId: "demo-lab" }, impression: { kind: "DIGITAL_SCAN", fileRef: "scan-demo-1" }, items: [{ type: "CROWN", teeth: [46], material: "ZIRCONIA", shade: "A2" }] }, k("wo")));
console.log(JSON.stringify({ seeded: ORG, note: "synthetic data only; demo forms carry a demo review reference, which is not a legal review" }));
await db.close();
