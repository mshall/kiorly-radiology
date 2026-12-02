import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { buildSite, createWorld, iso, ok, outbox, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";
import { dispatchOutbox } from "../src/outbox.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { kiorex: "CONNECTED", label: "res" }); });
after(async () => { await w.close(); });
const dr = () => who.dentist(S.orgId), a = () => who.assistant(S.orgId);
const count = async (sql: string, args: unknown[] = []) => w.db.system(async (c) => (await c.query(sql, args)).rows[0].n as number);

test("idempotent replay returns the same result and writes exactly one outbox row and one audit entry", async () => {
  ok(await w.call(dr(), "POST", "/v1/exams", { examId: "ix1", patientRef: S.patient, dentition: "PERMANENT" }, { key: "k-start-ix1" }));
  const first = ok(await w.call(dr(), "POST", "/v1/exams/ix1/sign", {}, { key: "k-sign-ix1" }));
  const audits = await count("select count(*)::int n from audit_log where org_id=$1", [S.orgId]);
  const again = ok(await w.call(dr(), "POST", "/v1/exams/ix1/sign", {}, { key: "k-sign-ix1" }));
  assert.deepEqual(again, first);
  assert.equal(await count("select count(*)::int n from outbox where org_id=$1 and idempotency_key='DentalExamSigned:ix1'", [S.orgId]), 1);
  assert.equal(await count("select count(*)::int n from audit_log where org_id=$1", [S.orgId]), audits, "a replay writes no new audit entry");
  // a new key for the same action is a new request and the domain refuses it (already signed), still no second event
  assert.equal((await w.call(dr(), "POST", "/v1/exams/ix1/sign", {}, { key: "k-sign-ix1-b" })).body.code, "SIGNED_IMMUTABLE");
  assert.equal(await count("select count(*)::int n from outbox where org_id=$1 and event->>'name'='DentalExamSigned'", [S.orgId]), 1);
  // parallel duplicates of one request: all succeed with one effect
  const same = await Promise.all(Array.from({ length: 6 }, () => w.call(dr(), "POST", "/v1/patients", { patientRef: "par1", dob: "2001-01-01" }, { key: "k-par-0001" })));
  assert.ok(same.every((r) => r.status === 200 && r.body.id === "par1"), JSON.stringify(same.map((r) => r.status)));
  assert.equal(await count("select count(*)::int n from patients where org_id=$1 and patient_ref='par1'", [S.orgId]), 1);
});

test("optimistic concurrency: parallel changes against one revision, exactly one wins, the rest get 409 VERSION_CONFLICT", async () => {
  const items = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `i${n}`, procedureCode: "KD-EXAM", phase: 1 }));
  const plan = ok(await w.call(dr(), "POST", "/v1/plans", { planId: "cc1", patientRef: S.patient, items }));
  const rs = await Promise.all(items.map((it) => w.call(dr(), "POST", `/v1/plans/cc1/items/${it.id}/status`, { status: "DEFERRED", reason: "patient asked to wait", expectedRev: plan.rev })));
  assert.equal(rs.filter((r) => r.status === 200).length, 1, JSON.stringify(rs.map((r) => r.body.code ?? "ok")));
  assert.ok(rs.filter((r) => r.status !== 200).every((r) => r.status === 409 && r.body.code === "VERSION_CONFLICT"));
  const now = ok(await w.call(dr(), "GET", "/v1/plans/cc1"));
  assert.equal(now.rev, plan.rev + 1); assert.equal(now.plan.items.filter((i: any) => i.status === "DEFERRED").length, 1);
  // the same on a chart: a stale revision cannot overwrite a newer one
  const ex = ok(await w.call(dr(), "POST", "/v1/exams", { examId: "cc-ex", patientRef: "par1", dentition: "PERMANENT" }));
  ok(await w.call(dr(), "PUT", "/v1/exams/cc-ex/teeth/11", { findings: [{ condition: "FRACTURE", surfaces: ["I"] }], expectedRev: ex.rev }));
  const stale = await w.call(dr(), "PUT", "/v1/exams/cc-ex/teeth/12", { findings: [{ condition: "FRACTURE", surfaces: ["I"] }], expectedRev: ex.rev });
  assert.deepEqual([stale.status, stale.body.code], [409, "VERSION_CONFLICT"]);
  assert.equal((await w.call(dr(), "POST", "/v1/exams/cc-ex/sign", { expectedRev: ex.rev })).status, 409);
});

test("imaging port down: the request is kept as PENDING_REFERRAL, charting and plans keep working, retry completes it once", async () => {
  w.imaging.down = true;
  try {
    const r = ok(await w.call(dr(), "POST", "/v1/imaging-requests", { requestId: "pd1", patientRef: S.patient, modality: "CBCT", teeth: [46], justification: "implant site planning", route: "RADIOLOGY_REFERRAL" }));
    assert.equal(r.state, "PENDING_REFERRAL"); assert.match(r.lastError, /unreachable/); assert.equal(r.referralRef, null);
    assert.equal(w.imaging.calls.length, 0);
    ok(await w.call(dr(), "POST", "/v1/exams", { examId: "pd-ex", patientRef: "kid1", dentition: "PRIMARY" }));
    ok(await w.call(dr(), "PUT", "/v1/exams/pd-ex/teeth/55", { findings: [{ condition: "CARIES", surfaces: ["O"] }] }));
    ok(await w.call(dr(), "POST", "/v1/plans", { planId: "pd-plan", patientRef: "kid1", items: [{ id: "a", procedureCode: "KD-FLUOR", phase: 1 }] }));
    ok(await w.call(dr(), "POST", "/v1/plans/pd-plan/present", {}));
    assert.equal((await w.call(dr(), "POST", "/v1/imaging-requests/pd1/retry", {})).body.state, "PENDING_REFERRAL");
    assert.equal(ok(await w.call(dr(), "GET", "/v1/imaging-requests/pd1")).attempts, 2);
  } finally { w.imaging.down = false; }
  const done = ok(await w.call(dr(), "POST", "/v1/imaging-requests/pd1/retry", {}));
  assert.equal(done.state, "REFERRED"); assert.equal(done.referralRef, "ref-pd1");
  ok(await w.call(dr(), "POST", "/v1/imaging-requests/pd1/retry", {}));
  assert.equal(w.imaging.calls.filter((c) => c.referralId === "pd1").length, 1, "an already referred request is never sent twice");
  assert.equal(w.imaging.calls[0]!.idempotencyKey, `imaging:${S.orgId}:pd1`);
  assert.equal(await count("select count(*)::int n from outbox where org_id=$1 and idempotency_key='DentalImagingRequested:pd1'", [S.orgId]), 1);
});

test("chair double booking under concurrency: the database exclusion constraint lets exactly one win", async () => {
  const rs = await Promise.all(Array.from({ length: 8 }, (_, n) => w.call(a(), "POST", "/v1/chair-bookings", { appointmentRef: `race${n}`, chairId: S.chair, start: iso("11"), end: iso("11", "30") })));
  assert.equal(rs.filter((r) => r.status === 200).length, 1, JSON.stringify(rs.map((r) => r.body.code ?? "ok")));
  assert.ok(rs.filter((r) => r.status !== 200).every((r) => r.status === 409 && r.body.code === "SLOT_UNAVAILABLE"));
  // the constraint itself, bypassing every application check, including the turnover tail
  await assert.rejects(w.db.tenant(S.orgId, (c) => c.query("insert into chair_bookings(org_id,id,chair_id,starts_at,ends_at,turnover_minutes,during) values($1,'raw1',$2,$3,$4,0,tstzrange($3::timestamptz,$4::timestamptz,'[)'))", [S.orgId, S.chair, iso("11", "10"), iso("11", "20")])), (e: any) => e.code === "SLOT_UNAVAILABLE");
  assert.equal((await w.call(a(), "POST", "/v1/chair-bookings", { appointmentRef: "tail", chairId: S.chair, start: iso("11", "40"), end: iso("12") })).body.code, "SLOT_UNAVAILABLE", "inside the turnover tail");
  ok(await w.call(a(), "POST", `/v1/chair-bookings/race${rs.findIndex((r) => r.status === 200)}/cancel`, {}));
  ok(await w.call(a(), "POST", "/v1/chair-bookings", { appointmentRef: "after-cancel", chairId: S.chair, start: iso("11"), end: iso("11", "30") }));
  // an out-of-service chair is refused
  ok(await w.call(who.admin(S.orgId), "POST", "/v1/chairs", { chairId: "chair-oos", branchId: "b1", label: "Broken", status: "OUT_OF_SERVICE" }));
  assert.equal((await w.call(a(), "POST", "/v1/chair-bookings", { appointmentRef: "oos", chairId: "chair-oos", start: iso("13"), end: iso("14") })).body.code, "CHAIR_UNAVAILABLE");
});

test("a pack can be used once even when two visits race for it", async () => {
  ok(await w.call(a(), "POST", "/v1/sterilizer-cycles", { cycleId: "rc1", sterilizerId: "rs1", cycleNumber: 1, program: "P134", measured: { temperatureC: 135, holdMinutes: 5 }, chemicalIndicator: "PASS", biologicalIndicator: "PASS" }));
  ok(await w.call(a(), "POST", "/v1/packs", { packId: "rp1", cycleId: "rc1", label: "set" }));
  const rs = await Promise.all(["v1", "v2", "v3"].map((v) => w.call(a(), "POST", "/v1/packs/rp1/use", { visitRef: v, patientRef: S.patient })));
  assert.equal(rs.filter((r) => r.status === 200).length, 1);
  assert.ok(rs.filter((r) => r.status !== 200).every((r) => r.body.code === "PACK_ALREADY_USED"));
});

test("database failure: a failed transaction leaves no partial state; killed connections are replaced by the pool", async () => {
  await assert.rejects(w.db.tenant(S.orgId, async (c) => { await c.query("insert into patients(org_id,patient_ref,dob) values($1,'ghost','2000-01-01')", [S.orgId]); throw new Error("boom"); }), /boom/);
  assert.equal(await count("select count(*)::int n from patients where patient_ref='ghost'"), 0);
  // an error after the business write rolls the whole operation back, including the command record and audit entry
  const before = await count("select count(*)::int n from audit_log where org_id=$1", [S.orgId]);
  assert.equal((await w.call(dr(), "POST", "/v1/plans", { planId: "bad-plan", patientRef: S.patient, items: [{ id: "x", procedureCode: "KD-NOPE", phase: 1 }] }, { key: "k-bad-plan" })).body.code, "PLAN_INVALID");
  assert.equal(await count("select count(*)::int n from audit_log where org_id=$1", [S.orgId]), before);
  assert.equal(await count("select count(*)::int n from commands where key='k-bad-plan'"), 0);
  // terminate every backend of this database, then keep working
  const killer = new pg.Client({ connectionString: process.env.KD_TEST_ADMIN_URL ?? "postgres://postgres:postgres@localhost:5433/postgres" }); await killer.connect();
  await killer.query("select pg_terminate_backend(pid) from pg_stat_activity where datname=$1 and pid <> pg_backend_pid()", [w.dbName]); await killer.end();
  await new Promise((r) => setTimeout(r, 150));
  const r = await w.call(dr(), "POST", "/v1/patients", { patientRef: "after-outage", dob: "2001-01-01" }, { key: "k-after-outage" });
  const again = r.status === 200 ? r : await w.call(dr(), "POST", "/v1/patients", { patientRef: "after-outage", dob: "2001-01-01" }, { key: "k-after-outage" });
  assert.equal(again.status, 200); assert.equal(again.body.id, "after-outage");
  assert.equal((await w.call(dr(), "GET", "/v1/patients/after-outage")).status, 200);
});

test("outbox dispatch: retry with backoff, delivered once marked SENT, disconnected organisations never queue for Kiorex", async () => {
  // No Kiorex receiver accepts Dental events today (src/wire.ts KIOREX_ROUTED is empty), so rows are queued here by hand to test the dispatcher mechanics.
  await w.db.system((c) => c.query("update outbox set status='PENDING', last_error=null where org_id=$1", [S.orgId]));
  const pending = (await outbox(w, S.orgId)).filter((e) => e.status === "PENDING"); assert.ok(pending.length > 0);
  const t0 = new Date(w.clock.t);
  const failed = await dispatchOutbox(w.db, async () => { throw new Error("kiorex down"); }, t0);
  assert.equal(failed.failed, pending.length); assert.equal(failed.sent, 0);
  assert.equal((await dispatchOutbox(w.db, async () => undefined, t0)).sent, 0, "backoff: not due yet");
  const sent: string[] = [];
  const later = new Date(t0.getTime() + 3_600_000 + 1000);
  assert.equal((await dispatchOutbox(w.db, async (ev) => { sent.push((ev as any).idempotencyKey); }, later)).sent, pending.length);
  assert.equal(new Set(sent).size, sent.length);
  const local = await buildSite(w, { kiorex: "DISCONNECTED", label: "loc" });
  ok(await w.call(who.dentist(local.orgId), "POST", "/v1/exams", { examId: "e", patientRef: local.patient, dentition: "PERMANENT" }));
  ok(await w.call(who.dentist(local.orgId), "POST", "/v1/exams/e/sign", {}));
  const ev = await outbox(w, local.orgId); assert.equal(ev.length, 1); assert.equal(ev[0]!.status, "SENT");
});
