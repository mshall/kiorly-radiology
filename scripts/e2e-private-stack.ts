// Black-box E2E on a private synthetic stack: the Radiology API and the Dental API run as real processes (main.ts, simulated adapters) on private ports with
// throwaway databases, and a local HTTP receiver stands in for the Kiorex radiology webhook (it verifies the Kiorly webhook signature with @kiorex/contracts and
// can be switched "down" to simulate Kiorex being offline). Everything is driven over HTTP with short-lived tokens. Synthetic data only; nothing leaves the machine.
//
//   E2E_ADMIN_URL=postgres://postgres:postgres@127.0.0.1:<port>/postgres node scripts/e2e-private-stack.ts
//
// What is NOT exercised here: the Kiorly Clinic process (its RadiologyReferralIssued is delivered by the service identity exactly as the Kiorex relay would),
// the real Kiorex platform, Passport sign-in (the patient's Kiorex link is written directly, labelled below), real PACS, push or notification providers.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { verifyWebhook, validateEvent } from "@kiorex/contracts";
import { TokenService } from "../apps/api/src/auth.ts";
import type { Principal } from "../apps/api/src/auth.ts";
import { TokenService as DentalTokens } from "../apps/dental-api/src/auth.ts";
import type { Principal as DentalPrincipal } from "../apps/dental-api/src/auth.ts";
import { who, dicomLike, integrity } from "../apps/api/test/helpers.ts";
import { who as dwho, buildSite as dentalSite, giveConsent } from "../apps/dental-api/test/helpers.ts";

const ADMIN = process.env.E2E_ADMIN_URL; if (!ADMIN) throw new Error("E2E_ADMIN_URL is required (a private Postgres; never a shared or live database)");
if (/kiorly|kiorex_platform|kiorex_account/.test(new URL(ADMIN).pathname)) throw new Error("refusing a shared database name");
const RUN = `${process.pid}_${Math.floor(Math.random() * 1e5)}`;
const SECRET = "e2e-webhook-secret-0123456789abcdef", TOKEN = "e2e-token-secret-0123456789abcdef0123456", DTOKEN = "e2e-dental-token-secret-0123456789abcdef";
const results: { step: string; ok: boolean; detail?: string }[] = [];
const check = (step: string, cond: unknown, detail?: string) => { results.push({ step, ok: !!cond, ...(detail ? { detail } : {}) }); console.log(`${cond ? "PASS" : "FAIL"}  ${step}${detail ? `  (${detail})` : ""}`); };

// ---- databases and processes ----
const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect();
const dbs = { rad: `kr_e2e_${RUN}`, den: `kd_e2e_${RUN}` };
for (const d of Object.values(dbs)) await admin.query(`create database ${d}`);
const url = (d: string) => { const u = new URL(ADMIN); u.pathname = `/${d}`; return u.toString(); };
const freePort = async () => { const s = createServer(); await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r())); const p = (s.address() as AddressInfo).port; s.close(); return p; };

// Kiorex stand-in: verifies every signature; "down" answers 503
let kxDown = false; const kxReceived: { type: string; env: Record<string, any>; sigOk: boolean; contractOk: boolean; raw: string }[] = [];
const kx = createServer((req, res) => { let b = ""; req.on("data", (x) => (b += x)); req.on("end", () => {
  if (kxDown) { res.statusCode = 503; res.end("{}"); return; }
  const sigOk = verifyWebhook({ secret: SECRET, body: b, timestamp: String(req.headers["x-kiorly-timestamp"]), signature: String(req.headers["x-kiorly-signature"]) }).ok;
  const env = JSON.parse(b); const contractOk = (validateEvent(env.type, env) as { valid: boolean }).valid;
  kxReceived.push({ type: env.type, env, sigOk, contractOk, raw: b }); res.statusCode = sigOk ? 200 : 401; res.end("{}");
}); });
await new Promise<void>((r) => kx.listen(0, "127.0.0.1", () => r()));
const kxUrl = `http://127.0.0.1:${(kx.address() as AddressInfo).port}/api/v1/webhooks/radiology`;

const RPORT = await freePort(), DPORT = await freePort();
const procs: ChildProcess[] = [];
const start = (file: string, env: Record<string, string>) => { const p = spawn(process.execPath, [file], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] }); p.stderr?.on("data", (x) => { const s = String(x); if (!/ExperimentalWarning|MODULE_TYPELESS|trace-warnings|Reparsing/.test(s)) process.stderr.write(`[${file.includes("dental") ? "dental" : "radiology"}] ${s}`); }); procs.push(p); return p; };
start("apps/api/src/main.ts", { RM_MODE: "simulated", NODE_ENV: "development", PORT: String(RPORT), DATABASE_URL: url(dbs.rad), RM_TOKEN_SECRET: TOKEN, RM_ATTESTATION_SECRET: "e2e-attestation-secret-0123456789abcdef", RM_IMAGE_SECRET: "e2e-image-secret-0123456789abcdef01", RM_IDENTITY_KEY: "e2e-identity-key-0123456789",
  RM_KIOREX_WEBHOOK_URL: kxUrl, RM_KIOREX_CLIENT_KEY: "kr_e2e_client", KX_SECRET_RADIOLOGY_WEBHOOK: SECRET, RM_OUTBOX_INTERVAL_MS: "500", KX_CONTRACT_STRICT: "1", RM_INBOX_TICK: "on" });
start("apps/dental-api/src/main.ts", { KD_MODE: "simulated", NODE_ENV: "development", PORT: String(DPORT), DATABASE_URL: url(dbs.den), KD_TOKEN_SECRET: DTOKEN, KX_CONTRACT_STRICT: "1" });
const RBASE = `http://127.0.0.1:${RPORT}`, DBASE = `http://127.0.0.1:${DPORT}`;
for (const b of [RBASE, DBASE]) { for (let i = 0; i < 120; i++) { try { if ((await fetch(`${b}/healthz`)).ok) break; } catch { /* starting */ } await sleep(250); } }
check("both APIs start as real processes on private ports", (await fetch(`${RBASE}/healthz`)).ok && (await fetch(`${DBASE}/healthz`)).ok, `radiology :${RPORT}, dental :${DPORT}`);

// ---- HTTP helpers ----
const rt = new TokenService(TOKEN), dt = new DentalTokens(DTOKEN);
async function call(base: string, token: string | null, method: string, path: string, body?: unknown, key?: string): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (method !== "GET") headers["idempotency-key"] = key ?? randomUUID();
  const res = await fetch(base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text(); let parsed: any = text; try { parsed = JSON.parse(text); } catch { /* raw */ }
  return { status: res.status, body: parsed };
}
const R = (p: Principal, method: string, path: string, body?: unknown, key?: string) => call(RBASE, rt.sign(p, 600), method, path, body, key);
const code = (r: { body: any }) => r.body?.code ?? r.body?.error;
const must = async (r: Promise<{ status: number; body: any }>, what: string) => { const x = await r; if (x.status >= 300) throw new Error(`${what}: ${x.status} ${JSON.stringify(x.body).slice(0, 300)}`); return x.body; };
const svc = (org: string): Principal => ({ userId: "kiorex-platform", orgId: org, role: "SERVICE", permissions: ["radiology.inbox.deliver"], departmentIds: "*" });
const waitFor = async (pred: () => boolean, ms = 20_000) => { const t = Date.now(); while (Date.now() - t < ms) { if (pred()) return true; await sleep(200); } return false; };

async function radiologySite(label: string, connected: boolean) {
  const id = `${label}_${randomUUID().slice(0, 6)}`; const A = who.kiorly(id), adm = who.admin(id);
  await must(R(A, "POST", "/v1/admin/organizations", { id, name: id, orgCode: id.replace(/[^a-z0-9]/gi, "").slice(-5).toUpperCase(), structure: "INDEPENDENT_ORGANIZATION", kiorex: connected ? "CONNECTED" : "DISCONNECTED", hostVerticals: [] }), "provision");
  const s = { orgId: id, branchId: `${id}_b`, deptId: `${id}_d`, ct: `${id}_ctm`, ctService: `${id}_ct`, patientKey: "" };
  await must(R(adm, "POST", "/v1/branches", { id: s.branchId, name: "Main" }), "branch");
  await must(R(adm, "POST", "/v1/departments", { id: s.deptId, branchId: s.branchId, type: "radiology", name: "Radiology" }), "department");
  await must(R(adm, "POST", "/v1/services", { id: s.ctService, departmentId: s.deptId, modality: "CT", code: "CT-HEAD", nameEn: "CT head", priceMinor: 120000 }), "service");
  await must(R(adm, "POST", "/v1/equipment", { id: s.ct, branchId: s.branchId, name: "CT 1", modalities: ["CT"], requiredQualification: "CT_OPERATOR", turnaroundMinutes: 10 }), "equipment");
  await must(R(A, "PUT", "/v1/config/entitlements", { value: ["radiology.access", "radiology.marketplace"], reason: "synthetic plan" }), "entitlements");
  await must(R(adm, "PUT", "/v1/config/flags", { value: { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.inbound_inbox"], gateEvidence: { "radiology.enabled": "E2E", "radiology.marketplace": "E2E", "radiology.inbound_inbox": "E2E" } }, reason: "private e2e" }), "flags");
  await must(R(adm, "PUT", "/v1/config/release_policy", { value: { releaseRequiresPayment: false, peerReviewRequired: false }, reason: "defaults" }), "policy");
  if (connected) for (const [level, lid] of [["organization", id], ["branch", s.branchId], ["department", s.deptId], ["service", s.ctService]]) await must(R(adm, "PUT", `/v1/marketplace/${level}/${lid}`, { enabled: true, reason: "connect" }), "switch");
  s.patientKey = (await must(R(who.reception(id), "POST", "/v1/patients", { fullName: "Synthetic Patient", dob: "1990-01-01", phone: `0100${Math.floor(Math.random() * 1e7)}` }), "patient")).patientKey;
  return s;
}
const announce = (type: string, ref: string, data: Record<string, unknown>) => ({ eventId: randomUUID(), type, aggregateType: type.startsWith("Patient") ? "PatientConsent" : "RadiologyReferral", aggregateId: ref, occurredAt: new Date().toISOString(), data });
const issued = (ref: string, v: number, patientRef: string) => announce("RadiologyReferralIssued", ref, { referralId: v === 1 ? ref : `${ref}:v${v}`, clinicId: "clinic-e2e", patientRef, version: v, modality: "CT", priority: "ROUTINE", issuedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 14 * 864e5).toISOString(), digestSha256: "b".repeat(64), trustLevel: "PLATFORM_ATTESTED", consentToken: `ct-${ref}-${v}` });
let slotN = 0; const slot = () => { const s = new Date(Date.UTC(2027, 0, 11 + Math.floor(slotN / 8), 8 + (slotN % 8))); slotN++; return { start: s.toISOString(), end: new Date(s.getTime() + 30 * 60000).toISOString() }; };

/** Booking to signed report over HTTP. Returns ids. */
async function examToSigned(s: Awaited<ReturnType<typeof radiologySite>>, referralId: string) {
  const recep = who.reception(s.orgId), tech = who.tech(s.orgId), rad = who.radiologist(s.orgId);
  const bk = await must(R(recep, "POST", "/v1/bookings", { serviceId: s.ctService, patientKey: s.patientKey, equipmentId: s.ct, ...slot(), referralId, referralItemId: "i1" }), "booking");
  await must(R(recep, "POST", `/v1/bookings/${bk.bookingId}/confirm`, {}), "confirm"); await must(R(recep, "POST", `/v1/bookings/${bk.bookingId}/check-in`, {}), "check-in");
  const ex = await must(R(recep, "POST", "/v1/exams", { bookingId: bk.bookingId }), "exam");
  await must(R(recep, "POST", `/v1/exams/${ex.examId}/identity`, { proof: { method: "ID_SIGHTED", checkedBy: "recep-1" } }), "identity");
  await must(R(rad, "POST", `/v1/exams/${ex.examId}/screen`, { answers: { pregnancy: "NO" }, decision: { decision: "CLEARED", reason: "synthetic screening reviewed" } }), "screen");
  await must(R(tech, "POST", `/v1/exams/${ex.examId}/schedule`, { equipmentId: s.ct }), "schedule");
  return { bookingId: bk.bookingId as string, examId: ex.examId as string, recep, tech, rad, async rest() {
    await must(R(tech, "POST", `/v1/exams/${ex.examId}/start`, {}), "start"); await must(R(tech, "POST", `/v1/exams/${ex.examId}/acquisition`, { outcome: "COMPLETE" }), "acquisition");
    const bytes = dicomLike(randomUUID().slice(0, 8)); await must(R(tech, "POST", `/v1/exams/${ex.examId}/upload`, { base64: Buffer.from(bytes).toString("base64"), sha256: integrity(bytes) }), "upload");
    await must(R(tech, "POST", `/v1/exams/${ex.examId}/qc`, { pass: true }), "qc");
    const rep = await must(R(rad, "POST", `/v1/exams/${ex.examId}/report`, { radiologistId: rad.userId }), "assign");
    await must(R(rad, "PUT", `/v1/reports/${rep.reportId}/draft`, { content: { language: "en", technique: "synthetic", findings: "no acute abnormality (synthetic)", impression: "normal (synthetic)" } }), "draft");
    await must(R(rad, "POST", `/v1/reports/${rep.reportId}/sign`, {}), "sign");
    return rep.reportId as string;
  } };
}

try {
  // ================= Flow 1: Clinic referral -> imaging -> released report -> patient view (connected centre) =================
  const S = await radiologySite("e2e", true);
  const pdb = new pg.Client({ connectionString: url(dbs.rad) }); await pdb.connect();
  await pdb.query("update patients set kiorex_passport_ref='kxp_e2e_1' where org_id=$1 and patient_key=$2", [S.orgId, S.patientKey]); // stands in for the Passport scan link (not exercised here)
  const ev1 = issued("cr-e2e-1", 1, "clinic-pt-1");
  const d1 = await R(svc(S.orgId), "POST", "/v1/inbound/events", { source: "kiorex", event: ev1 });
  check("Clinic referral announced through the inbox (service identity)", d1.status === 200 && d1.body.outcome === "APPLIED", JSON.stringify(d1.body));
  const d1b = await R(svc(S.orgId), "POST", "/v1/inbound/events", { source: "kiorex", event: ev1 });
  check("failure path: the same event again is a duplicate (no second effect)", d1b.body.outcome === "DUPLICATE_IGNORED");
  const staffDeliver = await R(who.reception(S.orgId), "POST", "/v1/inbound/events", { source: "kiorex", event: issued("cr-x", 1, "p") });
  check("failure path: a staff token cannot deliver inbound events", staffDeliver.status === 403);
  const bad = await R(who.reception(S.orgId), "POST", "/v1/referral-intake/accept", { source: "kiorex", referralId: "cr-e2e-1", patientKey: S.patientKey, consentToken: "wrong", procedureCode: "CT-HEAD", bodyRegion: "HEAD" });
  check("failure path: a wrong consent token is refused (422 REFERRAL_NOT_VALID)", bad.status === 422 && code(bad) === "REFERRAL_NOT_VALID", `${bad.status} ${code(bad)}`);
  const acc = await must(R(who.reception(S.orgId), "POST", "/v1/referral-intake/accept", { source: "kiorex", referralId: "cr-e2e-1", patientKey: S.patientKey, consentToken: "ct-cr-e2e-1-1", procedureCode: "CT-HEAD", bodyRegion: "HEAD" }), "accept");
  check("reception accepts the referral with the patient's consent token (MANUALLY_CONFIRMED)", acc.trust === "MANUALLY_CONFIRMED", acc.referralId);
  const f1 = await examToSigned(S, acc.referralId); const reportId = await f1.rest();
  const rel = await must(R(f1.rad, "POST", `/v1/reports/${reportId}/release`, {}), "release");
  check("report signed and released over HTTP", rel.state === "RELEASED");
  const got = await waitFor(() => kxReceived.some((e) => e.type === "RadiologyReportReleased"));
  const relEv = kxReceived.find((e) => e.type === "RadiologyReportReleased");
  check("RadiologyReportReleased reached the Kiorex receiver, signed and contract-valid", got && !!relEv?.sigOk && !!relEv?.contractOk);
  check("the event carries the patient's Kiorex reference and the seal hash, never the local key or report text", relEv?.env.data.patientRef === "kxp_e2e_1" && /^[a-f0-9]{64}$/.test(relEv?.env.data.contentHash ?? "") && !relEv?.raw.includes(S.patientKey) && !/synthetic\)|Synthetic Patient/.test(relEv?.raw ?? ""));
  check("only report events went to Kiorex (no local events leaked)", kxReceived.every((e) => ["RadiologyReportReleased", "RadiologyCriticalFindingEscalated"].includes(e.type)));
  const pt = who.patient(S.orgId, S.patientKey);
  const mine = await R(pt, "GET", "/v1/me/reports/list");
  check("patient read-through: the patient sees their released report", mine.status === 200 && JSON.stringify(mine.body).includes(reportId));
  const doc = await call(RBASE, rt.sign(pt, 600), "GET", `/v1/me/reports/${reportId}/document`);
  check("patient read-through: the sealed document opens for the patient", doc.status === 200);

  // ================= Flow 2: critical finding with acknowledgement =================
  await must(R(svc(S.orgId), "POST", "/v1/inbound/events", { source: "kiorex", event: issued("cr-e2e-2", 1, "clinic-pt-1") }), "announce 2");
  const acc2 = await must(R(who.reception(S.orgId), "POST", "/v1/referral-intake/accept", { source: "kiorex", referralId: "cr-e2e-2", patientKey: S.patientKey, consentToken: "ct-cr-e2e-2-1", procedureCode: "CT-HEAD", bodyRegion: "HEAD" }), "accept 2");
  const f2 = await examToSigned(S, acc2.referralId); const rep2 = await f2.rest();
  const cf = await must(R(f2.rad, "POST", `/v1/reports/${rep2}/critical`, { description: "synthetic critical finding", responsibleClinicianId: "dr-ref", channels: ["PHONE_CALL"], chain: [{ level: 0, recipientUserId: "dr-ref", ackWithinMinutes: 10 }] }), "critical");
  const crit = await R(who.reception(S.orgId), "GET", "/v1/critical");
  check("critical finding raised and listed for staff", crit.status === 200 && JSON.stringify(crit.body).includes(cf.findingId));
  const blockedRelease = await R(f2.rad, "POST", `/v1/reports/${rep2}/release`, {});
  const wrongAck = await R({ ...who.doctor(S.orgId), userId: "someone-else", permissions: ["radiology.view"] }, "POST", `/v1/critical/${cf.findingId}/acknowledge`, {});
  check("failure path: only the responsible clinician can acknowledge", wrongAck.status >= 400, `status ${wrongAck.status}`);
  const ack = await R({ ...who.doctor(S.orgId), userId: "dr-ref", permissions: ["radiology.view"] }, "POST", `/v1/critical/${cf.findingId}/acknowledge`, {});
  check("the responsible clinician acknowledges; escalation stops", ack.status === 200 && ack.body.acknowledgedBy === "dr-ref");
  const rel2 = await R(f2.rad, "POST", `/v1/reports/${rep2}/release`, {});
  check("a critical finding never holds the report back (release succeeds; the acknowledgement loop runs separately)", blockedRelease.status === 200 && (rel2.status === 200 || rel2.status === 409), `release ${blockedRelease.status}, repeat ${rel2.status}`);

  // ================= Failure paths: cancel race, revoked consent, cross-tenant =================
  await must(R(svc(S.orgId), "POST", "/v1/inbound/events", { source: "kiorex", event: issued("cr-e2e-3", 1, "clinic-pt-3") }), "announce 3");
  const acc3 = await must(R(who.reception(S.orgId), "POST", "/v1/referral-intake/accept", { source: "kiorex", referralId: "cr-e2e-3", patientKey: S.patientKey, consentToken: "ct-cr-e2e-3-1", procedureCode: "CT-HEAD", bodyRegion: "HEAD" }), "accept 3");
  const f3 = await examToSigned(S, acc3.referralId);
  await must(R(svc(S.orgId), "POST", "/v1/inbound/events", { source: "kiorex", event: announce("RadiologyReferralCancelled", "cr-e2e-3", { referralId: "cr-e2e-3", clinicId: "clinic-e2e", patientRef: "clinic-pt-3", version: 1, reasonCode: "CLINICAL_CHANGE", cancelledAt: new Date().toISOString() }) }), "cancel 3");
  const st3 = await R(f3.tech, "POST", `/v1/exams/${f3.examId}/start`, {});
  check("race: a cancellation after booking stops the exam from starting (409 REFERRAL_WITHDRAWN)", st3.status === 409 && code(st3) === "REFERRAL_WITHDRAWN", `${st3.status} ${code(st3)}`);
  await must(R(svc(S.orgId), "POST", "/v1/inbound/events", { source: "kiorex", event: issued("cr-e2e-4", 1, "clinic-pt-4") }), "announce 4");
  await must(R(svc(S.orgId), "POST", "/v1/inbound/events", { source: "kiorex", event: announce("PatientConsentRevoked", "con-4", { patientId: "clinic-pt-4", consentId: "con-4", purposeCode: "CARE_COORDINATION", eventVersion: 1, tenantId: "t", correlationId: randomUUID() }) }), "revoke 4");
  const acc4 = await R(who.reception(S.orgId), "POST", "/v1/referral-intake/accept", { source: "kiorex", referralId: "cr-e2e-4", patientKey: S.patientKey, consentToken: "ct-cr-e2e-4-1", procedureCode: "CT-HEAD", bodyRegion: "HEAD" });
  check("revoked consent: the announced referral can no longer be accepted (409 REFERRAL_WITHDRAWN)", acc4.status === 409 && code(acc4) === "REFERRAL_WITHDRAWN", `${acc4.status} ${code(acc4)}`);
  const T2 = await radiologySite("e2eb", true);
  const cross = await R(who.radiologist(T2.orgId), "GET", `/v1/reports/${reportId}`);
  check("cross-tenant: another centre's radiologist gets 404 for this report", cross.status === 404, `status ${cross.status}`);
  const crossPt = await R(who.patient(T2.orgId, S.patientKey), "GET", "/v1/me/reports/list");
  check("cross-tenant: the same patient key in another centre sees nothing", crossPt.status === 200 && !JSON.stringify(crossPt.body).includes(reportId));
  const crossIntake = await R(who.reception(T2.orgId), "GET", "/v1/referral-intake");
  check("cross-tenant: another centre sees none of these announcements", crossIntake.status === 200 && Array.isArray(crossIntake.body) && crossIntake.body.length === 0);

  // ================= Kiorex offline, then back =================
  kxDown = true; const before = kxReceived.length;
  await must(R(svc(S.orgId), "POST", "/v1/inbound/events", { source: "kiorex", event: issued("cr-e2e-5", 1, "clinic-pt-1") }), "announce 5");
  const acc5 = await must(R(who.reception(S.orgId), "POST", "/v1/referral-intake/accept", { source: "kiorex", referralId: "cr-e2e-5", patientKey: S.patientKey, consentToken: "ct-cr-e2e-5-1", procedureCode: "CT-HEAD", bodyRegion: "HEAD" }), "accept 5");
  const f5 = await examToSigned(S, acc5.referralId); const rep5 = await f5.rest();
  const rel5 = await R(f5.rad, "POST", `/v1/reports/${rep5}/release`, {});
  check("Kiorex offline: clinical work and release continue", rel5.status === 200);
  await sleep(1500); const pend = (await R({ ...who.admin(S.orgId), permissions: ["radiology.inbox.replay"] }, "GET", "/v1/outbound/events?status=PENDING")).body;
  check("Kiorex offline: the release waits in the outbox with a retry scheduled", Array.isArray(pend) && pend.some((r: any) => r.type === "RadiologyReportReleased" && r.attempts >= 1), JSON.stringify(pend).slice(0, 160));
  kxDown = false;
  const mineRel = () => kxReceived.filter((e) => e.type === "RadiologyReportReleased" && e.env.data.reportId === rep5);
  const back = await waitFor(() => mineRel().length >= 1, 40_000); await sleep(2000);
  const after = (await R({ ...who.admin(S.orgId), permissions: ["radiology.inbox.replay"] }, "GET", "/v1/outbound/events")).body;
  const ids = kxReceived.map((e) => e.env.eventId);
  check("Kiorex back: the queued release is delivered exactly once (backoff), and no event id is ever delivered twice", back && mineRel().length === 1 && new Set(ids).size === ids.length, JSON.stringify({ got: kxReceived.slice(before).map((e) => [e.type, e.sigOk, e.contractOk]), rows: (after as any[]).slice(0, 3).map((r) => [r.type, r.status, r.attempts, r.last_error]) }));

  // ================= Standalone mode: a disconnected centre with Kiorex unreachable =================
  kxDown = true; const D = await radiologySite("e2esa", false); const beforeSa = kxReceived.length;
  const paper = await must(R(who.reception(D.orgId), "POST", "/v1/referrals/paper", { referralId: `pp-${RUN}`, patientKey: D.patientKey, referrer: null, items: [{ itemId: "i1", modality: "CT", procedureCode: "CT-HEAD", bodyRegion: "HEAD" }], clinicalIndication: "synthetic", priority: "ROUTINE", expiresAt: new Date(Date.now() + 30 * 864e5).toISOString() }), "paper referral");
  await must(R(who.reception(D.orgId), "POST", `/v1/referrals/pp-${RUN}/confirm`, { method: "PHONED_REFERRER" }), "confirm paper");
  const fd = await examToSigned(D, `pp-${RUN}`); const repd = await fd.rest(); const reld = await R(fd.rad, "POST", `/v1/reports/${repd}/release`, {});
  const queuedSa = (await R({ ...who.admin(D.orgId), permissions: ["radiology.inbox.replay"] }, "GET", "/v1/outbound/events?status=PENDING")).body;
  check("standalone (disconnected, Kiorex down): the full flow completes and nothing is queued for Kiorex", reld.status === 200 && Array.isArray(queuedSa) && queuedSa.length === 0 && kxReceived.length === beforeSa, paper.trust);
  kxDown = false;
  await pdb.end();

  // ================= Dental: visit -> treatment plan -> payment (idempotent), controlled Rx refused =================
  const dworld = { call: async (p: DentalPrincipal | string | null, method: string, path: string, body?: unknown, o: { key?: string; noKey?: boolean } = {}) => call(DBASE, p ? (typeof p === "string" ? p : dt.sign(p, 600)) : null, method, path, body, o.noKey ? undefined : o.key) } as never;
  const ds = await dentalSite(dworld, { label: "e2ed" });
  const dr = dwho.dentist(ds.orgId), dadm = dwho.admin(ds.orgId), bill = { ...dwho.viewer(ds.orgId), userId: "bill-1", permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"] };
  const D_ = (p: DentalPrincipal, m: string, path: string, body?: unknown, key?: string) => call(DBASE, dt.sign(p, 600), m, path, body, key);
  await must(D_(dr, "POST", "/v1/exams", { examId: "e1", patientRef: ds.patient, dentition: "PERMANENT" }), "dental exam");
  await must(D_(dr, "PUT", "/v1/exams/e1/teeth/16", { findings: [{ condition: "CARIES", surfaces: ["O"] }] }), "odontogram"); await must(D_(dr, "POST", "/v1/exams/e1/sign", {}), "sign exam");
  await must(D_(dr, "POST", "/v1/plans", { planId: "pl", patientRef: ds.patient, items: [{ id: "i1", procedureCode: "KD-EXAM", phase: 1 }, { id: "i2", procedureCode: "KD-FILL-COMP", phase: 2, tooth: 16, surfaces: ["O"] }] }), "plan");
  await must(D_(dadm, "PUT", "/v1/config/fee-schedule", { currency: "EGP", pricesMinor: { "KD-EXAM": 30000, "KD-FILL-COMP": 80000 } }), "fees (synthetic)");
  await must(D_(dr, "POST", "/v1/plans/pl/present", {}), "present"); await giveConsent(dworld, ds.orgId, ds.patient, "c-pl"); await must(D_(dr, "POST", "/v1/plans/pl/accept", { by: "PATIENT", consentRef: "c-pl" }), "accept plan");
  const sess = await must(D_(dr, "POST", "/v1/plans/pl/items/i1/session", {}), "treat");
  check("dental visit: odontogram, signed exam, two-phase plan accepted with consent, first item treated", sess.plan.items[0].status === "DONE");
  await must(D_(bill, "POST", "/v1/invoices", { invoiceId: "inv1", patientRef: ds.patient, planId: "pl", itemIds: ["i1", "i2"], extraLines: [] }), "invoice"); await must(D_(bill, "POST", "/v1/invoices/inv1/issue", {}), "issue");
  const p1 = await must(D_(bill, "POST", "/v1/invoices/inv1/payments", { amountMinor: 50000, method: "CARD", reference: "pos-1" }, "pay-e2e-0001"), "payment");
  const p2 = await must(D_(bill, "POST", "/v1/invoices/inv1/payments", { amountMinor: 50000, method: "CARD", reference: "pos-1" }, "pay-e2e-0001"), "payment replay");
  check("dental payment: a replayed request (same Idempotency-Key) never charges twice", p1.paidMinor === 50000 && p2.paidMinor === 50000, `balance ${p2.balanceMinor}`);
  const rxer = { ...dr, permissions: [...dr.permissions, "dental.prescribe"] };
  const rx = await D_(rxer, "POST", "/v1/prescriptions", { prescriptionId: "rx-c", patientRef: ds.patient, items: [{ drug: "Brand Z", dose: "1", route: "ORAL", frequency: "daily", durationDays: 2, controlled: true }], indication: "pain" });
  check("dental eRx safety: a controlled medicine is refused (422 CONTROLLED_NOT_PERMITTED)", rx.status === 422 && code(rx) === "CONTROLLED_NOT_PERMITTED", `${rx.status} ${code(rx)}`);
  const dcross = await D_(dwho.dentist(`other_${RUN}`), "GET", `/v1/patients/${ds.patient}/plans`);
  check("dental cross-tenant: another organisation cannot read this patient's plans", dcross.status >= 400 || (Array.isArray(dcross.body?.plans) && dcross.body.plans.length === 0), `status ${dcross.status}`);
} catch (e) {
  check("unexpected error", false, (e as Error).stack?.split("\n").slice(0, 3).join(" | "));
} finally {
  for (const p of procs) p.kill("SIGTERM"); kx.close(); await sleep(500);
  for (const d of Object.values(dbs)) await admin.query(`drop database if exists ${d} with (force)`).catch(() => undefined);
  await admin.end();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (process.env.E2E_REPORT) (await import("node:fs")).writeFileSync(process.env.E2E_REPORT, JSON.stringify({ at: new Date().toISOString(), checks: results }, null, 2));
  process.exit(failed.length ? 1 : 0);
}
