// E46 outbound, G-P1-03 producer evidence: every domain event a full clinical flow emits is a published contract event (1.19.0 / 1.26.0) with a real emission
// site in the transactional outbox; only the types the Kiorly receiver accepts are queued, signed (Kiorly webhook HMAC) and delivered; refusals dead-letter at
// once; replay is permissioned, needs a reason and is audited.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { verifyWebhook, validateEvent } from "@kiorly/contracts";
import { signedWebhookSender, toWireEnvelope } from "@kiorly/vertical-framework";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { dispatchOutbox } from "../src/outbox.ts";
import { contractPort, RADIOLOGY_AGGREGATES } from "../src/wire.ts";
import { RADIOLOGY_EVENTS } from "@kiorly/radiology-domain";

const SECRET = "synthetic-webhook-secret-0123456789";
let w: World; let S: Site; let D: Site;
let mode: "ok" | "forbidden" | "error" = "ok"; const received: { body: string; headers: Record<string, string | string[] | undefined> }[] = [];
const srv = createServer((req, res) => { let b = ""; req.on("data", (x) => (b += x)); req.on("end", () => { received.push({ body: b, headers: req.headers }); res.statusCode = mode === "ok" ? 200 : mode === "forbidden" ? 403 : 500; res.end("{}"); }); });
let url = "";
const ops = (org: string) => ({ ...who.admin(org), userId: "ops-1", permissions: ["radiology.inbox.replay", "radiology.view"] });
const rows = async (org: string) => (await w.db.system((c) => c.query("select id::text id, event, status, last_error, attempts from outbox where org_id=$1 order by id", [org]))).rows as { id: string; event: { name: string; eventId: string; occurredAt: string; tenantId: string; payload: Record<string, unknown> }; status: string; last_error: string | null; attempts: number }[];
const send = () => signedWebhookSender({ url, secret: SECRET, clientKey: "kr_test_client" }, RADIOLOGY_AGGREGATES, contractPort);

before(async () => {
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r())); url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/v1/webhooks/radiology`;
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "wire" }); D = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "wired" });
});
after(async () => { await w.close(); srv.close(); });

test("every Radiology domain event is a published contract event with an aggregate mapping", () => {
  for (const name of Object.keys(RADIOLOGY_EVENTS)) { assert.ok(contractPort.dataFields(name), `${name} is in @kiorly/contracts`); assert.ok(RADIOLOGY_AGGREGATES[name], `${name} has an aggregate`); }
});

test("a full flow emits contract-valid events through the outbox; only the release (patient linked to Kiorly) is queued and it is delivered signed, without the local key", async () => {
  await w.db.system((c) => c.query("update patients set kiorly_passport_ref='kxp_wire_1' where org_id=$1 and patient_key=$2", [S.orgId, S.patientKey]));
  const f = await fullFlow(w, S, { hh: "09" }); await w.app.releaseReport(f.rad, f.reportId);
  await w.app.createShare(f.rad, f.reportId, { audience: "REFERRER", basis: "PATIENT_REQUEST", consentBy: "patient" });
  const cf = await w.app.raiseCritical(f.rad, f.reportId, { description: "synthetic critical", responsibleClinicianId: "dr-ref", channels: ["PHONE_CALL"], chain: [{ level: 0, recipientUserId: "dr-ref", ackWithinMinutes: 10 }, { level: 1, recipientUserId: "director-1", ackWithinMinutes: 10 }] });
  w.clock.t += 11 * 60_000; await w.app.escalationTick();
  await w.app.acknowledgeCritical({ ...who.doctor(S.orgId), userId: "director-1", permissions: ["radiology.view", "radiology.report"] }, cf.findingId);
  await w.app.amendReport(f.rad, f.reportId, "AMENDMENT", "synthetic correction");
  await w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "t", findings: "corrected (synthetic)", impression: "corrected (synthetic)" });
  await w.app.signReport(f.rad, f.reportId); await w.app.releaseReport(f.rad, f.reportId);
  const all = await rows(S.orgId); const types = new Set(all.map((r) => r.event.name));
  for (const t of ["RadiologyReferralVerified", "RadiologyAppointmentBooked", "RadiologyPatientCheckedIn", "RadiologyExaminationStarted", "RadiologyExaminationCompleted", "ImagingStudyReceived", "ImagingQualityCheckCompleted", "RadiologyReportSigned", "RadiologyReportReleased", "RadiologyReportShared", "RadiologyCriticalFindingEscalated", "CriticalFindingAcknowledged", "RadiologyReportAmended", "RadiologyChargeCaptured"]) assert.ok(types.has(t), `the flow emitted ${t}`);
  for (const r of all) { const env = toWireEnvelope(r.event, RADIOLOGY_AGGREGATES, contractPort); const v = validateEvent(env.type, env) as { valid: boolean; errors?: string[] }; assert.ok(v.valid, `${r.event.name}: ${(v.errors ?? []).join("; ")}`); }
  const queued = all.filter((r) => r.status === "PENDING").map((r) => r.event.name).sort();
  assert.deepEqual(queued, ["RadiologyCriticalFindingEscalated", "RadiologyReportReleased", "RadiologyReportReleased"], "only the types Kiorly accepts are queued; everything else is LOCAL_ONLY");
  received.length = 0; mode = "ok";
  const out = await dispatchOutbox(w.db, send(), new Date(w.now())); assert.deepEqual(out, { sent: 3, failed: 0, dead: 0 });
  for (const m of received) {
    assert.ok(verifyWebhook({ secret: SECRET, body: m.body, timestamp: String(m.headers["x-kiorly-timestamp"]), signature: String(m.headers["x-kiorly-signature"]) }).ok, "signature verifies with the contracts helper");
    assert.equal(m.headers["x-kiorly-client-key"], "kr_test_client");
    const env = JSON.parse(m.body); assert.ok(!("patientKey" in env.data), "the local patient key never leaves"); assert.ok(!m.body.includes(S.patientKey));
    if (env.type === "RadiologyReportReleased") { assert.equal(env.data.patientRef, "kxp_wire_1"); assert.match(env.data.contentHash, /^[a-f0-9]{64}$/); assert.ok(env.data.releasedAt); assert.equal(env.aggregateType, "RadiologyReport"); }
    assert.ok(!/synthetic critical|corrected \(synthetic\)|Synthetic Patient/.test(m.body), "no clinical text or names in the event");
  }
  assert.deepEqual(await dispatchOutbox(w.db, send(), new Date(w.now())), { sent: 0, failed: 0, dead: 0 }, "nothing is sent twice");
});

test("a disconnected organisation, or a patient with no Kiorly link, queues nothing", async () => {
  const f = await fullFlow(w, D, { hh: "10" }); await w.app.releaseReport(f.rad, f.reportId);
  assert.equal((await rows(D.orgId)).filter((r) => r.status === "PENDING").length, 0);
  await w.db.system((c) => c.query("update patients set kiorly_passport_ref=null where org_id=$1", [S.orgId]));
  const before = (await rows(S.orgId)).length; const g = await fullFlow(w, S, { hh: "11" }); await w.app.releaseReport(g.rad, g.reportId);
  const rel = (await rows(S.orgId)).slice(before).find((r) => r.event.name === "RadiologyReportReleased")!; assert.equal(rel.status, "SENT"); assert.equal(rel.last_error, "LOCAL_ONLY");
});

test("a refusal (403) is dead at once; a 500 retries; replay needs the permission and a reason, is audited, and delivers once after the cause is fixed", async () => {
  await w.db.system((c) => c.query("update patients set kiorly_passport_ref='kxp_wire_2' where org_id=$1", [S.orgId]));
  const f = await fullFlow(w, S, { hh: "12" }); await w.app.releaseReport(f.rad, f.reportId);
  await w.db.system((c) => c.query("update outbox set created_at = (event->>'occurredAt')::timestamptz where org_id=$1", [S.orgId])); // F-03: the dead-letter horizon runs from created_at, and this world's clock is not the database clock
  mode = "error"; assert.deepEqual(await dispatchOutbox(w.db, send(), new Date(w.now())), { sent: 0, failed: 1, dead: 0 });
  const pend = (await rows(S.orgId)).find((r) => r.status === "PENDING")!; assert.equal(pend.attempts, 1); assert.match(pend.last_error!, /HTTP_500/);
  mode = "forbidden"; assert.deepEqual(await dispatchOutbox(w.db, send(), new Date(Date.parse(w.now()) + 3_600_000)), { sent: 0, failed: 0, dead: 1 });
  const dead = await w.app.listOutbound(ops(S.orgId), "DEAD"); assert.equal(dead.length, 1); assert.match(dead[0]!.last_error, /HTTP_403/);
  await rejectsCode(w.app.listOutbound(who.reception(S.orgId)), "FORBIDDEN");
  await rejectsCode(w.app.replayOutbound(ops(S.orgId), { ids: [dead[0]!.id] }), "REASON_REQUIRED");
  assert.equal((await w.app.replayOutbound(ops(D.orgId), { ids: [dead[0]!.id], reason: "other tenant tries" })).results[0]!.outcome, "SKIPPED", "another organisation cannot revive this row");
  mode = "ok"; const r = await w.app.replayOutbound(ops(S.orgId), { ids: [dead[0]!.id, "999999"], reason: "receiver registration fixed" });
  assert.deepEqual(r.results.map((x: { outcome: string }) => x.outcome), ["REQUEUED", "SKIPPED"]);
  assert.deepEqual(await dispatchOutbox(w.db, send(), new Date(Date.parse(w.now()) + 7_200_000)), { sent: 1, failed: 0, dead: 0 });
  const aud = (await w.db.system((c) => c.query("select count(*)::int n from audit_log where org_id=$1 and action='OUTBOX_REPLAYED'", [S.orgId]))).rows[0].n; assert.equal(aud, 1);
});

test("a payload that does not match the contract is dead at once with CONTRACT_INVALID (never sent)", async () => {
  const ev = { eventId: "e-bad", name: "RadiologyReportReleased", occurredAt: w.now(), tenantId: S.orgId, payload: { reportId: "r", versionNo: 1, organizationId: S.orgId, patientRef: "x", contentHash: "not-a-hash", releasedAt: w.now() } };
  await w.db.system((c) => c.query("insert into outbox(org_id,idempotency_key,event,status) values($1,'bad-1',$2,'PENDING')", [S.orgId, JSON.stringify(ev)]));
  received.length = 0; const out = await dispatchOutbox(w.db, send(), new Date(Date.parse(w.now()) + 9_000_000)); assert.equal(out.dead, 1); assert.equal(received.length, 0);
  assert.match((await rows(S.orgId)).find((r) => r.event.eventId === "e-bad")!.last_error!, /^CONTRACT_INVALID/);
});

test("G-P1-04: the engine's claim means four dispatchers running at once deliver each due row exactly once", async () => {
  const base = (await rows(S.orgId)).find((r) => r.event.name === "RadiologyReportReleased")!;
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    const eventId = `00000000-0000-4000-8000-00000000000${i}`; ids.push(eventId);
    await w.db.system((c) => c.query("insert into outbox(org_id,idempotency_key,event,status,next_attempt_at) values($1,$2,$3,'PENDING',$4)", [S.orgId, `par-${i}-${eventId}`, JSON.stringify({ ...base.event, eventId }), new Date(0)]));
  }
  received.length = 0; mode = "ok";
  const at = new Date(Date.parse(w.now()) + 20_000_000);
  const outs = await Promise.all([1, 2, 3, 4].map(() => dispatchOutbox(w.db, send(), at)));
  assert.equal(outs.reduce((n, o) => n + o.sent, 0), 5, "five rows, five deliveries in total");
  const got = received.map((m) => JSON.parse(m.body).eventId as string).filter((x) => ids.includes(x)).sort();
  assert.deepEqual(got, [...ids].sort(), "each row reached the receiver once");
  assert.equal((await rows(S.orgId)).filter((r) => ids.includes(r.event.eventId) && r.status !== "SENT").length, 0);
});
