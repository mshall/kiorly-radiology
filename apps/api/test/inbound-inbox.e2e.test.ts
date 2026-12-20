// E46 inbound inbox + E18 referral consumer: idempotency, out-of-order convergence, retry/backoff, dead letter, audited replay, atomicity, isolation, flag and identity gates.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { inboxApi, PermanentError } from "../src/inbox.ts";
import type { Principal } from "../src/auth.ts";

let w: World; let S: Site; let T: Site;
const svc = (org: string): Principal => ({ userId: "kiorly-marketplace", orgId: org, role: "SERVICE", permissions: ["radiology.inbox.deliver"], departmentIds: "*" });
const ops = (org: string): Principal => ({ ...who.admin(org), userId: "ops-1", permissions: ["radiology.inbox.replay", "radiology.view"] });
const SRC = "clinic-7";
const issued = (ref: string, version: number, extra: Record<string, unknown> = {}) => ({ eventId: randomUUID(), type: "RadiologyReferralIssued", aggregateType: "RadiologyReferral", aggregateId: ref, occurredAt: "2027-01-10T08:00:00.000Z",
  data: { referralId: version === 1 ? ref : `${ref}:v${version}`, clinicId: "clinic-7", patientRef: "pt-ref-1", version, modality: "CT", priority: "URGENT", issuedAt: "2027-01-10T08:00:00.000Z", validUntil: "2027-01-17T08:00:00.000Z", digestSha256: "a".repeat(64), trustLevel: "PLATFORM_ATTESTED", consentToken: `secret-consent-${ref}-${version}`, ...extra } });
const cancelled = (ref: string, version: number) => ({ eventId: randomUUID(), type: "RadiologyReferralCancelled", aggregateType: "RadiologyReferral", aggregateId: ref, occurredAt: "2027-01-10T09:00:00.000Z", data: { referralId: ref, clinicId: "clinic-7", patientRef: "pt-ref-1", version, reasonCode: "CLINICAL_CHANGE", cancelledAt: "2027-01-10T09:00:00.000Z" } });
const superseded = (ref: string, version: number) => ({ eventId: randomUUID(), type: "RadiologyReferralSuperseded", aggregateType: "RadiologyReferral", aggregateId: ref, occurredAt: "2027-01-10T08:30:00.000Z", data: { referralId: ref, supersededBy: `${ref}:v${version + 1}`, clinicId: "clinic-7", patientRef: "pt-ref-1", version, supersededByVersion: version + 1, reasonCode: "AMENDED", supersededAt: "2027-01-10T08:30:00.000Z" } });
const rowsOf = async (org: string, ref?: string) => (await w.db.system((c) => c.query("select * from referral_intake where org_id=$1 and ($2::text is null or referral_id=$2)", [org, ref ?? null]))).rows;
const enable = (org: string) => w.app.setConfig(who.kiorly(org), "flags", { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.inbound_inbox"], gateEvidence: { "radiology.enabled": "G1", "radiology.marketplace": "G2", "radiology.inbound_inbox": "G3-test" } }, "enable the inbound inbox for the test");

before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "inb" }); T = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "inbt" }); });
after(async () => { await w.close(); });

test("gates: ON by default (GA) and switchable off by the centre, only the platform service identity delivers, and it needs the permission", async () => {
  await w.app.setConfig(who.admin(S.orgId), "flags", { enabled: [], disabled: ["radiology.inbound_inbox"] }, "switched off by the centre");
  await rejectsCode(w.app.deliverInbound(svc(S.orgId), { source: SRC, event: issued("r-gate", 1) }), "FEATURE_DISABLED");
  await enable(S.orgId); await enable(T.orgId);
  await rejectsCode(w.app.deliverInbound({ ...who.admin(S.orgId), permissions: ["radiology.inbox.deliver"] }, { source: SRC, event: issued("r-gate", 1) }), "FORBIDDEN");
  await rejectsCode(w.app.deliverInbound({ ...svc(S.orgId), permissions: [] }, { source: SRC, event: issued("r-gate", 1) }), "FORBIDDEN");
  await rejectsCode(w.app.deliverInbound(svc(S.orgId), { source: "bad source!", event: issued("r-gate", 1) }), "INVALID_INPUT");
  await rejectsCode(w.app.deliverInbound(svc(S.orgId), { source: SRC, event: { type: "x" } }), "INVALID_INPUT");
  assert.equal((await rowsOf(S.orgId)).length, 0);
});

test("an issued referral is announced once; the same event again is a duplicate; the consent token is never stored", async () => {
  const e = issued("r-1", 1);
  assert.equal((await w.app.deliverInbound(svc(S.orgId), { source: SRC, event: e })).outcome, "APPLIED");
  assert.equal((await w.app.deliverInbound(svc(S.orgId), { source: SRC, event: e })).outcome, "DUPLICATE_IGNORED");
  const r = await rowsOf(S.orgId, "r-1"); assert.equal(r.length, 1); assert.equal(r[0].status, "RECEIVED"); assert.equal(r[0].modality, "CT"); assert.equal(r[0].version, 1);
  assert.equal(r[0].consent_token_hash.length, 64);
  const stored = JSON.stringify((await w.db.system((c) => c.query("select payload from inbound_events"))).rows); assert.ok(!stored.includes("secret-consent"), "the consent token must not appear in the inbox");
  const list = await w.app.listReferralIntake(who.reception(S.orgId)); assert.equal(list.length, 1);
});

test("out-of-order and repeated deliveries converge: a cancellation is a tombstone, an old version never overwrites a newer one", async () => {
  const org = S.orgId; const d = (e: unknown) => w.app.deliverInbound(svc(org), { source: SRC, event: e });
  await d(cancelled("r-2", 1)); await d(issued("r-2", 1)); assert.equal((await rowsOf(org, "r-2"))[0].status, "CANCELLED", "a late issued must not revive a cancelled referral");
  await d(issued("r-3", 2)); await d(issued("r-3", 1)); await d(superseded("r-3", 1)); const r3 = (await rowsOf(org, "r-3"))[0]; assert.equal(r3.version, 2); assert.equal(r3.status, "RECEIVED", "v2 already arrived: the stale v1 and its supersession change nothing");
  await d(issued("r-4", 1)); await d(superseded("r-4", 1)); assert.equal((await rowsOf(org, "r-4"))[0].status, "SUPERSEDED"); await d(issued("r-4", 2)); const r4 = (await rowsOf(org, "r-4"))[0]; assert.deepEqual([r4.status, r4.version], ["RECEIVED", 2]);
  await d(issued("r-4", 3)); await d(cancelled("r-4", 3)); assert.equal((await rowsOf(org, "r-4"))[0].status, "CANCELLED");
  assert.equal((await w.app.listReferralIntake(who.reception(org), "CANCELLED")).length, 2);
});

test("a malformed event is dead at once (retrying cannot fix it); replay needs permission, a reason and a dead event, is audited, and processed events are never reprocessed", async () => {
  const org = S.orgId; const bad = issued("r-bad", 1, { validUntil: "not a date" });
  assert.equal((await w.app.deliverInbound(svc(org), { source: SRC, event: bad })).outcome, "DEAD_LETTERED");
  assert.equal((await w.app.deliverInbound(svc(org), { source: SRC, event: bad })).outcome, "DEAD_LETTERED", "only a replay revives it");
  const dead = await w.app.listInbound(ops(org), "DEAD"); assert.equal(dead.length, 1); assert.match(dead[0]!.last_error, /validUntil/);
  await rejectsCode(w.app.listInbound(who.reception(org)), "FORBIDDEN"); await rejectsCode(w.app.replayInbound(who.reception(org), { eventIds: [bad.eventId], reason: "x" }), "FORBIDDEN");
  await rejectsCode(w.app.replayInbound(ops(org), { eventIds: [bad.eventId] }), "REASON_REQUIRED"); await rejectsCode(w.app.replayInbound(ops(org), { eventIds: [], reason: "retry" }), "INVALID_INPUT");
  const again = await w.app.replayInbound(ops(org), { eventIds: [bad.eventId, "unknown-id"], reason: "producer fixed the event?" });
  assert.deepEqual(again.results.map((r: any) => r.outcome), ["DEAD_LETTERED", "SKIPPED"], "still malformed: dead again; unknown id skipped");
  const okEvent = (await w.app.listInbound(ops(org), "PROCESSED"))[0]!; const skip = await w.app.replayInbound(ops(org), { eventIds: [okEvent.event_id], reason: "try to re-apply" }); assert.equal(skip.results[0]!.outcome, "SKIPPED");
  const trail = (await w.app.auditTrail(who.admin(org))).filter((a: any) => a.action === "INBOX_REPLAYED"); assert.equal(trail.length, 1);
});

test("transient failures retry with backoff, then dead-letter; replay after the cause is fixed applies it once; a failing handler leaves no half-applied effect", async () => {
  const org = T.orgId; let failing = true; let calls = 0;
  const flaky = inboxApi({ db: w.db, now: w.now } as any, { random: () => 0.99, handlers: {
    Flaky: async () => { calls++; if (failing) throw new Error("downstream unavailable"); },
    WriteThenFail: async (c, o, src, e, now) => { await c.query("insert into referral_intake(org_id,source,referral_id,version,status,updated_at) values($1,$2,'half-written',1,'RECEIVED',$3)", [o, src, now]); throw new Error("boom"); },
    Permanent: async () => { throw new PermanentError("cannot ever work"); },
  } });
  const ev = (type: string) => ({ eventId: randomUUID(), type, aggregateType: "X", aggregateId: "x", occurredAt: w.now(), data: {} });
  const flakyEvent = ev("Flaky");
  assert.equal((await flaky.deliverInbound(svc(org), { source: SRC, event: flakyEvent })).outcome, "RETRY_SCHEDULED");
  assert.equal((await flaky.deliverInbound(svc(org), { source: SRC, event: flakyEvent })).outcome, "NOT_DUE", "redelivery before the backoff expires does not hammer the handler"); assert.equal(calls, 1);
  for (let i = 2; i <= 4; i++) { w.clock.t += 120_000; assert.equal((await flaky.deliverInbound(svc(org), { source: SRC, event: flakyEvent })).outcome, "RETRY_SCHEDULED"); }
  w.clock.t += 120_000; assert.equal((await flaky.deliverInbound(svc(org), { source: SRC, event: flakyEvent })).outcome, "DEAD_LETTERED"); assert.equal(calls, 5, "five attempts, then dead");
  failing = false; const replayed = await flaky.replayInbound(ops(org), { eventIds: [flakyEvent.eventId], reason: "downstream restored" }); assert.equal(replayed.results[0]!.outcome, "APPLIED"); assert.equal(calls, 6);
  assert.equal((await flaky.deliverInbound(svc(org), { source: SRC, event: flakyEvent })).outcome, "DUPLICATE_IGNORED");
  assert.equal((await flaky.deliverInbound(svc(org), { source: SRC, event: ev("WriteThenFail") })).outcome, "RETRY_SCHEDULED");
  assert.equal((await rowsOf(org, "half-written")).length, 0, "the handler's own write rolled back with its failure");
  assert.equal((await flaky.deliverInbound(svc(org), { source: SRC, event: ev("Permanent") })).outcome, "DEAD_LETTERED");
  assert.equal((await flaky.deliverInbound(svc(org), { source: SRC, event: ev("NoSuchConsumer") })).outcome, "IGNORED_NO_CONSUMER");
});

test("the background tick retries due events and leaves the others", async () => {
  const org = T.orgId; let ok = false;
  const flaky = inboxApi({ db: w.db, now: w.now } as any, { random: () => 0.5, handlers: { Late: async () => { if (!ok) throw new Error("not yet"); } } });
  const e = { eventId: randomUUID(), type: "Late", aggregateType: "X", aggregateId: "x", occurredAt: w.now(), data: {} };
  assert.equal((await flaky.deliverInbound(svc(org), { source: SRC, event: e })).outcome, "RETRY_SCHEDULED");
  assert.equal((await flaky.inboxTick()).retried, 0, "not due yet"); ok = true; w.clock.t += 60_000;
  const t = await flaky.inboxTick(); assert.equal(t.applied, 1);
  assert.equal((await flaky.deliverInbound(svc(org), { source: SRC, event: e })).outcome, "DUPLICATE_IGNORED");
});

test("isolation: another organisation sees none of these events or announcements and cannot replay them", async () => {
  const other = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "inbo" });
  assert.deepEqual(await w.app.listInbound(ops(other.orgId)), []); assert.deepEqual(await w.app.listReferralIntake(who.reception(other.orgId)), []);
  const deadOfS = (await w.db.system((c) => c.query("select event_id from inbound_events where org_id=$1 and state='DEAD'", [S.orgId]))).rows[0].event_id;
  assert.equal((await w.app.replayInbound(ops(other.orgId), { eventIds: [deadOfS], reason: "not mine" })).results[0]!.outcome, "SKIPPED");
});

test("over HTTP: the platform service token delivers, the answer is the outcome, a staff token cannot", async () => {
  const { buildServer } = await import("../src/http.ts"); const srv = buildServer(w.app, w.tokens); await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`; const post = (tok: string, body: unknown) => fetch(base + "/v1/inbound/events", { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const e = issued("r-http", 1);
    const a = await post(w.tokens.sign(svc(S.orgId), 60), { source: SRC, event: e }); assert.equal(a.status, 200); assert.equal(((await a.json()) as any).outcome, "APPLIED");
    assert.equal(((await (await post(w.tokens.sign(svc(S.orgId), 60), { source: SRC, event: e })).json()) as any).outcome, "DUPLICATE_IGNORED");
    assert.equal((await post(w.tokens.sign(who.admin(S.orgId), 60), { source: SRC, event: issued("r-http2", 1) })).status, 403);
    assert.equal((await post(w.tokens.sign(svc(S.orgId), 60), { source: SRC, event: { nope: 1 } })).status, 400);
  } finally { await new Promise((r) => srv.close(r)); }
});
