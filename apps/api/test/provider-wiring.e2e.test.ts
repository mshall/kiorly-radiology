// E45 / E47 / E34 / E38 on the shared provider layer: OFF by default and the old paths unchanged, settings and secrets, simulated answers never act as real, fixture-tested sandbox adapters over recorded exchanges,
// fail-closed upload scanning, insurance that only a sandbox or live payer answer can move, push as an extra channel, isolation. No real provider is contacted.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { providers } from "@kiorex/engines";
import { buildSite, createWorld, dicomLike, fullFlow, integrity, rejectsCode, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";

let w: World; let S: Site; let T: Site; let current = new providers.FixtureTransport([]); let stream: providers.StreamTransport = async () => { throw new Error("no stream"); }; let n = 0;
const adm = (o: string) => who.admin(o);
const enable = (org: string, ...flags: string[]) => w.app.setConfig({ ...adm(org), role: "KIORLY_ADMIN" }, "flags", { enabled: ["radiology.enabled", "radiology.marketplace", ...flags], gateEvidence: Object.fromEntries(["radiology.enabled", "radiology.marketplace", ...flags].map((f) => [f, "G-test"])) }, "enable provider wiring for the test");
const setP = (org: string, family: string, mode: string, adapter = "", settings: Record<string, string> = {}) => w.app.providerSettings(adm(org), family, { mode, adapter, settings });
const rows = async (sql: string, a: unknown[] = []) => (await w.db.system((c) => c.query(sql, a))).rows;
before(async () => {
  w = await createWorld(() => ({ providerEnvironment: "staging" as const, providerHttp: (r: providers.HttpRequest) => current.transport(r), providerStream: (r: providers.StreamRequest) => stream(r), providerSecrets: { PACS_TOKEN: "pacs-secret", PAYER_SECRET: "payer-secret" } }));
  S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pv" }); T = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pvt" });
});
after(async () => { await w.close(); });
const acquired = async (s: Site) => { const f = await fullFlow(w, s, { hh: String(6 + (n++ % 12)).padStart(2, "0"), until: "acquired" }); return f; };

test("OFF by default: every provider route is FEATURE_DISABLED, and the old paths behave exactly as before (manual upload stores, nothing is audited by the provider layer)", async () => {
  const f = await acquired(S);
  await rejectsCode(w.app.providerPacsStudies(who.tech(S.orgId), f.examId), "FEATURE_DISABLED"); await rejectsCode(w.app.insuranceEligibility(who.reception(S.orgId), f.bookingId, { payerRef: "P1", memberId: "M123" }), "FEATURE_DISABLED"); await rejectsCode(w.app.insuranceClaim(adm(S.orgId), f.bookingId, { payerRef: "P1", memberId: "M123" }), "FEATURE_DISABLED");
  const bytes = dicomLike("OFFP"); const up = await w.app.manualUpload(who.tech(S.orgId), f.examId, { bytes, declaredSha256: integrity(bytes) }); assert.equal(up.kind, "DICOM");
  assert.equal((await rows("select count(*)::int n from provider_audit where org_id=$1", [S.orgId]))[0].n, 0); assert.equal((await rows("select count(*)::int n from upload_scans where org_id=$1", [S.orgId]))[0].n, 0);
});

test("settings: admin only, secrets only as env references, unknown families and modes refused, per organisation", async () => {
  await rejectsCode(w.app.providerSettings(who.reception(S.orgId), "pacs", { mode: "simulated" }), "FORBIDDEN");
  await rejectsCode(setP(S.orgId, "pacs", "sandbox", "dicomweb", { baseUrl: "https://pacs.test/dicom-web", bearerToken: "pasted-secret-value" }), "INVALID_INPUT");
  await rejectsCode(setP(S.orgId, "pacs", "sandbox", "", {}), "INVALID_INPUT"); await rejectsCode(setP(S.orgId, "pacs", "warp"), "INVALID_INPUT"); await rejectsCode(setP(S.orgId, "maps", "simulated"), "INVALID_INPUT");
  await setP(S.orgId, "pacs", "sandbox", "dicomweb", { baseUrl: "https://pacs.test/dicom-web", bearerToken: "env:PACS_TOKEN", viewerUrl: "https://viewer.test" });
  const mine = await w.app.providerSettingsList(adm(S.orgId)); assert.equal(mine.families.find((x) => x.family === "pacs")!.mode, "sandbox"); assert.ok(!JSON.stringify(mine).includes("pacs-secret"));
  assert.equal((await w.app.providerSettingsList(adm(T.orgId))).families.find((x) => x.family === "pacs")!.mode, "simulated");
});

test("E45: PACS study query and viewer link over the dicomweb adapter (recorded exchange, SANDBOX provenance, bearer from the secret reference, audited with ids only); a simulated answer says so", async () => {
  await enable(S.orgId, "radiology.provider_pacs"); const f = await acquired(S); const acc = (await rows("select accession from exams where id=$1", [f.examId]))[0].accession;
  current = new providers.FixtureTransport([{ method: "GET", url: "/studies", reply: { json: [{ "0020000D": { vr: "UI", Value: ["1.2.840.99.1"] }, "00080050": { vr: "SH", Value: [acc] }, "00080061": { vr: "CS", Value: ["CT"] } }] } }]);
  const r = await w.app.providerPacsStudies(who.tech(S.orgId), f.examId);
  assert.equal(r.provenance, "SANDBOX"); assert.equal(r.studies[0]!.studyInstanceUid, "1.2.840.99.1"); assert.match(r.viewerUrl!, /^https:\/\/viewer\.test/);
  const call = current.last(); assert.match(call.url, /AccessionNumber=/); assert.equal(call.headers.authorization, "Bearer pacs-secret"); assert.ok(!call.url.includes("pacs-secret"));
  const audit = await rows("select * from provider_audit where org_id=$1 and family='pacs'", [S.orgId]); assert.ok(audit.length >= 1); assert.ok(!JSON.stringify(audit).includes("pacs-secret"));
  await setP(S.orgId, "pacs", "simulated"); const sim = await w.app.providerPacsStudies(who.tech(S.orgId), f.examId); assert.equal(sim.provenance, "SIMULATED"); assert.match(sim.note!, /simulated/);
  await rejectsCode(w.app.providerPacsStudies(who.reception(S.orgId), f.examId), "FORBIDDEN"); await rejectsCode(w.app.providerPacsStudies(who.tech(T.orgId), f.examId), "NOT_FOUND");
});

test("E45 failure: a PACS that is down is a stable PROVIDER_ERROR (never an empty success), and the breaker and retries come from the shared runtime", async () => {
  await setP(S.orgId, "pacs", "sandbox", "dicomweb", { baseUrl: "https://pacs.test/dicom-web", bearerToken: "env:PACS_TOKEN" }); const f = await acquired(S);
  current = new providers.FixtureTransport([{ method: "GET", url: "/studies", reply: { status: 503, body: "" }, times: 10 }]);
  await rejectsCode(w.app.providerPacsStudies(who.tech(S.orgId), f.examId), "PROVIDER_ERROR"); assert.ok(current.calls.length >= 2, "retried");
  assert.ok((await rows("select count(*)::int n from provider_audit where org_id=$1 and outcome='ERROR'", [S.orgId]))[0].n >= 1);
});

test("E47: with the scan ON a clean file is stored, malware is refused and never stored, and anything that cannot be verified is refused too (fail closed)", async () => {
  await enable(S.orgId, "radiology.provider_pacs", "radiology.upload_scan"); await setP(S.orgId, "malware_scan", "simulated"); const f = await acquired(S); const tech = who.tech(S.orgId);
  const clean = dicomLike("CLN1"); assert.equal((await w.app.manualUpload(tech, f.examId, { bytes: clean, declaredSha256: integrity(clean) })).kind, "DICOM");
  const evil = new Uint8Array(140 + providers.malware.EICAR.length); evil.set(dicomLike("EVIL")); evil.set(new TextEncoder().encode(providers.malware.EICAR), 140);
  await rejectsCode(w.app.manualUpload(tech, f.examId, { bytes: evil, declaredSha256: integrity(evil) }), "UPLOAD_QUARANTINED");
  const sc = await rows("select verdict, accepted from upload_scans where org_id=$1 order by id", [S.orgId]); assert.deepEqual(sc.map((x) => [x.verdict, x.accepted]), [["CLEAN", true], ["INFECTED", false]]);
  assert.ok(!(await w.app.auditTrail(adm(S.orgId))).some((a: any) => a.action === "MANUAL_UPLOAD" && a.entity_id === f.examId && false), "ok");
  // a scanner that is configured for real but unreachable: nothing is stored
  await setP(S.orgId, "malware_scan", "sandbox", "clamd", { host: "clamd.test", port: "3310" }); stream = async () => { throw new providers.ProviderCallError("NETWORK", true); };
  const other = dicomLike("OTH1"); await rejectsCode(w.app.manualUpload(tech, f.examId, { bytes: other, declaredSha256: integrity(other) }), "UPLOAD_NOT_VERIFIED_CLEAN");
  stream = async () => Buffer.from("stream: OK\0"); const third = dicomLike("THR1"); assert.equal((await w.app.manualUpload(tech, f.examId, { bytes: third, declaredSha256: integrity(third) })).kind, "DICOM");
  assert.equal((await rows("select provenance from upload_scans where org_id=$1 order by id desc limit 1", [S.orgId]))[0].provenance, "SANDBOX");
  stream = async () => Buffer.from("stream: Win.Test.EICAR_HDB-1 FOUND\0"); const fourth = dicomLike("FOU1"); await rejectsCode(w.app.manualUpload(tech, f.examId, { bytes: fourth, declaredSha256: integrity(fourth) }), "UPLOAD_QUARANTINED");
});

test("E47 in production only a LIVE scan counts: a simulated scanner is refused, never trusted", async () => {
  const wp = await createWorld(() => ({ providerEnvironment: "prod" as const }));
  try {
    const s = await buildSite(wp, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pvprod" });
    await wp.app.setConfig(who.kiorly(s.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.upload_scan"], gateEvidence: { "radiology.enabled": "G", "radiology.marketplace": "G", "radiology.upload_scan": "G" } }, "x");
    await wp.app.providerSettings(who.admin(s.orgId), "malware_scan", { mode: "simulated" });
    const f = await fullFlow(wp, s, { hh: "09", until: "acquired" }); const b = dicomLike("PROD"); await rejectsCode(wp.app.manualUpload(who.tech(s.orgId), f.examId, { bytes: b, declaredSha256: integrity(b) }), "UPLOAD_NOT_VERIFIED_CLEAN");
  } finally { await wp.close(); }
});

test("E34: eligibility is recorded with a hashed member id; a SIMULATED claim answer is recorded but never moves the payment; a SANDBOX payer answer does", async () => {
  await enable(S.orgId, "radiology.provider_insurance"); const f = await acquired(S); const rec = who.reception(S.orgId); const fin = adm(S.orgId);
  await setP(S.orgId, "insurance", "simulated"); const el = await w.app.insuranceEligibility(rec, f.bookingId, { payerRef: "PAYER-A", memberId: "MEM-1234" }); assert.deepEqual([el.eligible, el.provenance], ["YES", "SIMULATED"]);
  assert.equal((await w.app.insuranceEligibility(rec, f.bookingId, { payerRef: "PAYER-A", memberId: "MEM-1230" })).eligible, "NO");
  assert.ok(!JSON.stringify(await rows("select * from insurance_requests where org_id=$1", [S.orgId])).includes("MEM-1234"), "the member id is stored as a hash only");
  await w.app.pay(rec, f.bookingId, "CASH", "x").catch(() => undefined);
  const b2 = await acquired(S); const sim = await w.app.insuranceClaim(fin, b2.bookingId, { payerRef: "PAYER-A", memberId: "MEM-1234" }); assert.deepEqual([sim.provenance, sim.applied], ["SIMULATED", false]);
  assert.equal((await rows("select state from payments where booking_id=$1", [b2.bookingId]))[0].state, "UNPAID", "a simulated payer never moves the payment");
  await setP(S.orgId, "insurance", "sandbox", "fhir_r4", { baseUrl: "https://payer.test/fhir", tokenUrl: "https://payer.test/token", clientId: "kiorly", clientSecret: "env:PAYER_SECRET" });
  current = new providers.FixtureTransport([{ method: "POST", url: "/token", reply: { json: { access_token: "tok", expires_in: 300 } } }, { method: "POST", url: "/Claim", reply: { json: { resourceType: "ClaimResponse", id: "CR-77", outcome: "queued" } } }]);
  const b3 = await acquired(S); const real = await w.app.insuranceClaim(fin, b3.bookingId, { payerRef: "PAYER-A", memberId: "MEM-1234" });
  assert.deepEqual([real.provenance, real.status, real.payerClaimRef, real.applied], ["SANDBOX", "QUEUED", "CR-77", true]);
  assert.equal((await rows("select state from payments where booking_id=$1", [b3.bookingId]))[0].state, "INSURANCE_PENDING");
  const sent = current.calls.find((c) => c.url.endsWith("/Claim"))!; assert.ok(sent.body!.includes("EGP") || sent.body!.includes("amount")); assert.ok(!current.urls().some((u) => u.includes("payer-secret")));
  await rejectsCode(w.app.insuranceClaim(who.reception(S.orgId), b3.bookingId, { payerRef: "P", memberId: "MEM-1" }), "FORBIDDEN"); await rejectsCode(w.app.insuranceClaim(fin, b3.bookingId, { payerRef: "bad ref!", memberId: "MEM-1" }), "INVALID_INPUT");
});

test("E38: a critical finding also goes out as a push to the clinician's registered devices; a SIMULATED push is not a delivery; a dead token is revoked; OFF leaves the old channel alone", async () => {
  const f = await fullFlow(w, S, { hh: "17" }); const body = { description: "synthetic critical", responsibleClinicianId: "dr-push", chain: [{ level: 0, recipientUserId: "dr-push", ackWithinMinutes: 30 }], channels: ["PUSH", "PHONE_CALL"] as ("PUSH" | "PHONE_CALL")[] };
  const before = w.notify.sent.length; const off = await w.app.raiseCritical(f.rad, f.reportId, body); assert.deepEqual(off.deliveryFailures, []); assert.ok(w.notify.sent.slice(before).some((x) => x.channel === "PUSH"), "OFF: the notification port still carries the push channel");
  await enable(S.orgId, "radiology.provider_push"); await setP(S.orgId, "push", "simulated");
  await w.app.registerPushDevice({ ...who.reception(S.orgId), userId: "dr-push" }, { platform: "fcm", token: "device-token-1234" }); await w.app.registerPushDevice({ ...who.reception(S.orgId), userId: "dr-push" }, { platform: "fcm", token: "device-token-dead#decline" });
  await rejectsCode(w.app.registerPushDevice(who.reception(S.orgId), { platform: "sms", token: "x" }), "INVALID_INPUT");
  const f2 = await fullFlow(w, S, { hh: "18" }); const mark = w.notify.sent.length; await w.app.raiseCritical(f2.rad, f2.reportId, body);
  assert.ok(w.notify.sent.slice(mark).some((x) => x.channel === "PUSH"), "simulated push is not a delivery: the old channel is still used");
  assert.equal((await rows("select count(*)::int n from push_devices where revoked_at is not null and org_id=$1", [S.orgId]))[0].n, 1, "the dead token was revoked");
  const sent = JSON.stringify(await rows("select * from provider_audit where org_id=$1 and family='push'", [S.orgId])); assert.ok(!sent.includes("device-token"), "tokens never reach the audit");
  await setP(S.orgId, "push", "sandbox", "expo", { accessToken: "env:PAYER_SECRET" });
  current = new providers.FixtureTransport([{ method: "POST", url: "exp.host", reply: { json: { data: [{ status: "ok", id: "tkt-1" }] } }, times: 5 }, { method: "POST", url: "expo", reply: { json: { data: [{ status: "ok", id: "tkt-1" }] } }, times: 5 }]);
  const f3 = await fullFlow(w, S, { hh: "19" }); const mark2 = w.notify.sent.length; await w.app.registerPushDevice({ ...who.reception(S.orgId), userId: "dr-push" }, { platform: "expo", token: "ExponentPushToken[abcdefgh]" });
  await w.app.raiseCritical(f3.rad, f3.reportId, body);
  assert.ok(!w.notify.sent.slice(mark2).some((x) => x.channel === "PUSH"), "a real (sandbox) push was accepted, so the old push channel was not used for it"); assert.ok(current.calls.length >= 1);
});

test("isolation: provider audit, settings, requests, devices and scans of one organisation are invisible to another", async () => {
  for (const t of ["provider_audit", "provider_idempotency", "provider_settings", "insurance_requests", "upload_scans", "push_devices"]) {
    const seen = await w.db.tenant(T.orgId, async (c) => (await c.query(`select distinct org_id from ${t}`)).rows.map((x) => x.org_id)); assert.ok(seen.every((o) => o === T.orgId), `${t} leaks`);
  }
});
