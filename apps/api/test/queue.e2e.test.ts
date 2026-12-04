// E14 Queue Management (Radiology): priority order with aging, one patient per call under concurrency, station rules, booking link, anonymous board, daily numbering in local time, isolation.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who, slot } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { effectiveRank } from "../src/queue.ts";

let w: World; let S: Site; let T: Site;
const rec = (org: string) => who.reception(org); const tech = (org: string) => ({ ...who.tech(org), permissions: ["radiology.queue.manage", "radiology.view", "radiology.acquire"] });
const enable = (org: string) => w.app.setConfig(who.kiorly(org), "flags", { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.queue"], gateEvidence: { "radiology.enabled": "G1", "radiology.marketplace": "G2", "radiology.queue": "G-queue-test" } }, "enable the queue for the test");
const join = (s: Site, priority: string, modality = "CT", patientKey = s.patientKey) => w.app.queueJoin(rec(s.orgId), { branchId: s.branchId, patientKey, modality, priority });
const call = (s: Site, station: string) => w.app.queueCallNext(tech(s.orgId), { branchId: s.branchId, station });
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "qa" }); T = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "qb" }); });
after(async () => { await w.close(); });

test("pure rule: only a routine ticket ages, after 45 minutes, to urgent rank; STAT and URGENT never change", () => {
  assert.equal(effectiveRank("ROUTINE", 44 * 60_000), 2); assert.equal(effectiveRank("ROUTINE", 45 * 60_000), 1); assert.equal(effectiveRank("URGENT", 999 * 60_000), 1); assert.equal(effectiveRank("STAT", 0), 0);
});

test("ON by default (GA), switchable off by the centre, and permissioned", async () => {
  await w.app.setConfig(who.admin(S.orgId), "flags", { enabled: [], disabled: ["radiology.queue"] }, "switched off by the centre");
  await rejectsCode(join(S, "ROUTINE"), "FEATURE_DISABLED"); await enable(S.orgId); await enable(T.orgId);
  await rejectsCode(w.app.queueJoin(who.tech(S.orgId, { permissions: ["radiology.view"] }), { branchId: S.branchId, patientKey: S.patientKey }), "FORBIDDEN");
  await rejectsCode(w.app.queueCallNext(rec(S.orgId), { branchId: S.branchId, station: "CT-1" }), "FORBIDDEN", );
  await rejectsCode(w.app.queueJoin(rec(S.orgId), { branchId: S.branchId, patientKey: S.patientKey, priority: "VIP" }), "INVALID_INPUT");
  await rejectsCode(w.app.queueJoin(rec(S.orgId), { branchId: "nope", patientKey: S.patientKey }), "NOT_FOUND");
});

test("called in order of priority, then arrival; numbers are per branch per day; nobody waiting is a null answer", async () => {
  const r1 = await join(S, "ROUTINE"); w.clock.t += 60_000; const r2 = await join(S, "ROUTINE"); w.clock.t += 60_000; const u1 = await join(S, "URGENT"); w.clock.t += 60_000; const s1 = await join(S, "STAT");
  assert.deepEqual([r1.position, r2.position, u1.position, s1.position], [1, 2, 1, 1], "position at the moment of joining: urgent and STAT jump ahead of the routine tickets");
  const order: string[] = []; for (const st of ["A", "B", "C", "D"]) { const t = await call(S, `st-${st}`); order.push(t!.id); await w.app.queueEvent(tech(S.orgId), t!.id, "done"); }
  assert.deepEqual(order, [s1.ticketId, u1.ticketId, r1.ticketId, r2.ticketId]);
  assert.equal(await call(S, "st-A"), null);
  assert.deepEqual([r1.label, r2.label].map((l) => l.slice(0, 2)), ["C-", "C-"]);
});

test("aging: a routine patient who has waited 45 minutes is served before an urgent one who just arrived", async () => {
  const r = await join(S, "ROUTINE"); w.clock.t += 46 * 60_000; const u = await join(S, "URGENT");
  const first = await call(S, "st-age-1"); assert.equal(first!.id, r.ticketId, "the long-waiting routine ticket goes first");
  const second = await call(S, "st-age-2"); assert.equal(second!.id, u.ticketId);
  for (const t of [first!, second!]) await w.app.queueEvent(tech(S.orgId), t.id, "done");
});

test("concurrency: six stations calling at once get six different patients, a seventh gets nobody", async () => {
  const org = T.orgId; const ids = []; for (let i = 0; i < 6; i++) { ids.push((await join(T, i % 2 ? "URGENT" : "ROUTINE")).ticketId); w.clock.t += 1000; }
  const got = await Promise.all(["a", "b", "c", "d", "e", "f"].map((s) => w.app.queueCallNext(tech(org), { branchId: T.branchId, station: `par-${s}` })));
  const taken = got.map((g) => g?.id); assert.equal(new Set(taken).size, 6, JSON.stringify(taken)); assert.deepEqual([...taken].sort(), [...ids].sort());
  assert.equal(await w.app.queueCallNext(tech(org), { branchId: T.branchId, station: "par-g" }), null);
});

test("station rules and transitions: one patient per station, release returns the patient to the line, invalid moves and stale versions are refused", async () => {
  const org = S.orgId; const a = await join(S, "ROUTINE"); const b = await join(S, "ROUTINE");
  const c1 = await call(S, "ct-room"); assert.equal(c1!.id, a.ticketId); await rejectsCode(call(S, "ct-room"), "STATION_BUSY");
  await rejectsCode(w.app.queueEvent(tech(org), a.ticketId, "done", 1), "VERSION_CONFLICT");
  const rel = await w.app.queueEvent(tech(org), a.ticketId, "release"); assert.equal(rel.state, "WAITING");
  assert.equal((await call(S, "ct-room"))!.id, a.ticketId, "released patient keeps their place by arrival time");
  await w.app.queueEvent(tech(org), a.ticketId, "start"); await rejectsCode(w.app.queueEvent(tech(org), a.ticketId, "start"), "INVALID_TRANSITION");
  await rejectsCode(w.app.queueEvent(rec(org), a.ticketId, "cancel"), "INVALID_TRANSITION"); await w.app.queueEvent(tech(org), a.ticketId, "done");
  assert.equal((await w.app.queueEvent(rec(org), b.ticketId, "cancel")).state, "CANCELLED"); await rejectsCode(w.app.queueEvent(tech(org), b.ticketId, "teleport"), "INVALID_INPUT");
  const c = await join(S, "ROUTINE"); const called = await call(S, "ct-room"); assert.equal((await w.app.queueEvent(tech(org), called!.id, "no-show")).state, "NO_SHOW"); assert.equal(c.ticketId, called!.id);
});

test("a booking joins once, only when confirmed or checked in, and brings its own patient and branch", async () => {
  const org = S.orgId; await w.app.setConfig(who.kiorly(org), "walk_in_modalities", ["CT"], "test");
  const bk = await w.app.createBooking(rec(org), { serviceId: S.ctService, patientKey: S.patientKey, equipmentId: S.ct, ...slot("15") });
  await rejectsCode(w.app.queueJoin(rec(org), { bookingId: bk.bookingId }), "INVALID_TRANSITION"); // still requested
  await w.app.bookingEvent(rec(org), bk.bookingId, "confirm", `c:${bk.bookingId}`);
  const t = await w.app.queueJoin(rec(org), { bookingId: bk.bookingId, priority: "URGENT" }); assert.match(t.label, /^C-\d{3}$/);
  await rejectsCode(w.app.queueJoin(rec(org), { bookingId: bk.bookingId }), "DUPLICATE");
  const row = (await w.db.system((c) => c.query("select patient_key, branch_id, modality from queue_tickets where id=$1", [t.ticketId]))).rows[0]; assert.deepEqual([row.patient_key, row.branch_id, row.modality], [S.patientKey, S.branchId, "CT"]);
  await w.app.queueEvent(rec(org), t.ticketId, "cancel"); assert.ok((await w.app.queueJoin(rec(org), { bookingId: bk.bookingId })).ticketId, "after a cancellation the booking can join again");
});

test("the board carries labels, positions and estimates only (no names, patient keys or ticket ids); the estimate follows the real service time", async () => {
  const org = T.orgId; for (const t of (await w.db.system((c) => c.query("select id from queue_tickets where org_id=$1 and state in ('CALLED','IN_PROGRESS','WAITING')", [org]))).rows) await w.app.queueEvent(tech(org), t.id as string, "no-show").catch(() => w.app.queueEvent(rec(org), t.id as string, "cancel"));
  const a = await join(T, "ROUTINE"); const b = await join(T, "ROUTINE");
  const first = await call(T, "board-1"); await w.app.queueEvent(tech(org), first!.id, "start"); w.clock.t += 20 * 60_000; await w.app.queueEvent(tech(org), first!.id, "done");
  const board = await w.app.queueBoard(who.reception(org), T.branchId); assert.equal(board.averageMinutes, 20); assert.deepEqual(board.waiting.map((x: any) => [x.position, x.estimatedWaitMinutes]), [[1, 0]]);
  const text = JSON.stringify(board); for (const secret of [T.patientKey, a.ticketId, b.ticketId, "Synthetic Patient"]) assert.ok(!text.includes(secret), `board leaked ${secret}`);
});

test("numbering restarts every local day (Cairo time, not UTC), and another organisation never sees these tickets", async () => {
  const org = S.orgId; w.clock.t = Date.parse("2027-03-10T21:30:00Z"); const late = await join(S, "ROUTINE"); // 23:30 in Cairo (UTC+2) on the 10th
  w.clock.t = Date.parse("2027-03-10T22:30:00Z"); const after = await join(S, "ROUTINE"); // 00:30 on the 11th in Cairo: a new day although UTC is still the 10th
  const rows = (await w.db.system((c) => c.query("select id, day::text d, seq from queue_tickets where id = any($1)", [[late.ticketId, after.ticketId]]))).rows;
  const by = Object.fromEntries(rows.map((r) => [r.id, r])); assert.equal(by[late.ticketId].d, "2027-03-10"); assert.equal(by[after.ticketId].d, "2027-03-11"); assert.equal(by[after.ticketId].seq, 1);
  await rejectsCode(w.app.queueTicket(rec(T.orgId), late.ticketId), "NOT_FOUND"); void org;
});
