// E14 Queue Management (Dental): priority order with aging, one patient per chair call under concurrency, station rules, appointment link, anonymous board, daily numbering in local time, flag and isolation.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { ALL_FLAGS, buildSite, createWorld, iso, ok, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { effectiveRank } from "../src/queue.ts";

let w: World; let S: Site; let OFF: Site; let T: Site;
const front = (org: string) => ({ ...who.viewer(org), userId: "fd-1", permissions: ["dental.view", "dental.front_desk"] });
const chairside = (org: string) => ({ ...who.assistant(org), permissions: ["dental.view", "dental.queue.manage"] });
const J = (s: Site, priority: string, patientRef = s.patient) => w.call(front(s.orgId), "POST", "/v1/queue/tickets", { patientRef, priority });
const C = (s: Site, station: string) => w.call(chairside(s.orgId), "POST", "/v1/queue/call-next", { station });
const E = (s: Site, id: string, event: string, who_: "chair" | "front" = "chair", extra: object = {}) => w.call(who_ === "chair" ? chairside(s.orgId) : front(s.orgId), "POST", `/v1/queue/tickets/${id}/${event}`, extra);
before(async () => { w = await createWorld(); S = await buildSite(w, { label: "dqa", flags: [...ALL_FLAGS, "dental.queue"] }); T = await buildSite(w, { label: "dqb", flags: [...ALL_FLAGS, "dental.queue"] }); OFF = await buildSite(w, { label: "dqoff" }); });
after(async () => { await w.close(); });

test("pure rule: only a routine ticket ages, after 45 minutes, to urgent rank", () => {
  assert.equal(effectiveRank("ROUTINE", 44 * 60_000), 2); assert.equal(effectiveRank("ROUTINE", 45 * 60_000), 1); assert.equal(effectiveRank("URGENT", 999 * 60_000), 1); assert.equal(effectiveRank("EMERGENCY", 0), 0);
});

test("OFF by default (flag, launch-locked) and permissioned", async () => {
  assert.equal((await J(OFF, "ROUTINE")).body.code, "FEATURE_DISABLED"); assert.equal((await w.call(front(OFF.orgId), "GET", "/v1/queue/board")).body.code, "FEATURE_DISABLED");
  assert.equal((await w.call(who.viewer(S.orgId), "POST", "/v1/queue/tickets", { patientRef: S.patient })).status, 403); assert.equal((await w.call(front(S.orgId), "POST", "/v1/queue/call-next", { station: "chair1" })).status, 403);
  assert.equal((await J(S, "VIP")).status, 400); assert.equal((await w.call(front(S.orgId), "POST", "/v1/queue/tickets", { patientRef: "nobody" })).status, 404);
});

test("called by priority then arrival; numbers per day; nobody waiting is an empty answer, not an error", async () => {
  const ids: Record<string, string> = {};
  for (const [k, pr] of [["r1", "ROUTINE"], ["r2", "ROUTINE"], ["u1", "URGENT"], ["e1", "EMERGENCY"]] as const) { ids[k] = ok(await J(S, pr)).ticketId; w.clock.t += 60_000; }
  const order: string[] = []; for (const st of ["c1", "c2", "c3", "c4"]) { const t = ok(await C(S, st)); order.push(t.id); ok(await E(S, t.id, "done")); }
  assert.deepEqual(order, [ids.e1, ids.u1, ids.r1, ids.r2]); assert.equal(ok(await C(S, "c1")).called, false);
});

test("aging: a routine patient who waited 45 minutes goes before an urgent one who just arrived", async () => {
  const r = ok(await J(S, "ROUTINE")); w.clock.t += 46 * 60_000; const u = ok(await J(S, "URGENT"));
  const a = ok(await C(S, "ag-1")), b = ok(await C(S, "ag-2")); assert.deepEqual([a.id, b.id], [r.ticketId, u.ticketId]); ok(await E(S, a.id, "done")); ok(await E(S, b.id, "done"));
});

test("concurrency: six chairs calling at once get six different patients, a seventh gets nobody", async () => {
  const ids: string[] = []; for (let i = 0; i < 6; i++) { ids.push(ok(await J(T, i % 2 ? "URGENT" : "ROUTINE")).ticketId); w.clock.t += 1000; }
  const got = await Promise.all(["a", "b", "c", "d", "e", "f"].map((s) => C(T, `par-${s}`))); const taken = got.map((g) => g.body.id);
  assert.equal(new Set(taken).size, 6, JSON.stringify(got.map((g) => g.body))); assert.deepEqual([...taken].sort(), [...ids].sort()); assert.equal(ok(await C(T, "par-g")).called, false);
});

test("chair rules and transitions: one patient per chair, release keeps the place, invalid moves and stale versions refused, cancel is a front-desk action", async () => {
  const a = ok(await J(S, "ROUTINE")), b = ok(await J(S, "ROUTINE"));
  assert.equal(ok(await C(S, "ch-x")).id, a.ticketId); assert.equal((await C(S, "ch-x")).body.code, "STATION_BUSY");
  assert.equal((await E(S, a.ticketId, "done", "chair", { expectedVersion: 1 })).body.code, "VERSION_CONFLICT");
  assert.equal(ok(await E(S, a.ticketId, "release")).state, "WAITING"); assert.equal(ok(await C(S, "ch-x")).id, a.ticketId);
  ok(await E(S, a.ticketId, "start")); assert.equal((await E(S, a.ticketId, "start")).body.code, "INVALID_TRANSITION"); assert.equal((await E(S, a.ticketId, "cancel", "front")).body.code, "INVALID_TRANSITION");
  assert.equal((await E(S, b.ticketId, "cancel", "chair")).status, 403, "the chair cannot cancel a patient"); assert.equal(ok(await E(S, b.ticketId, "cancel", "front")).state, "CANCELLED");
  ok(await E(S, a.ticketId, "done")); assert.equal((await E(S, a.ticketId, "teleport")).status, 400);
});

test("an appointment joins once, only while booked, confirmed or checked in, and brings its patient", async () => {
  const fd = { ...front(S.orgId), permissions: ["dental.view", "dental.front_desk", "dental.admin"] };
  ok(await w.call(fd, "POST", "/v1/appointments", { appointmentId: "qa-1", patientRef: S.patient, chairId: S.chair, dentistId: "dr-1", reason: "check-up", start: iso("09"), end: iso("09", "30") }));
  const t = ok(await w.call(fd, "POST", "/v1/queue/tickets", { appointmentId: "qa-1", priority: "URGENT" })); assert.match(t.label, /^D-\d{3}$/);
  assert.equal((await w.call(fd, "POST", "/v1/queue/tickets", { appointmentId: "qa-1" })).body.code, "DUPLICATE");
  assert.equal((await w.call(fd, "POST", "/v1/queue/tickets", { appointmentId: "nope" })).status, 404);
  ok(await E(S, t.ticketId, "cancel", "front")); ok(await w.call(fd, "POST", "/v1/queue/tickets", { appointmentId: "qa-1" }));
});

test("the board carries labels, positions and estimates only; the estimate follows the real chair time", async () => {
  for (const t of (await w.db.system((c) => c.query("select id from queue_tickets where org_id=$1 and state in ('WAITING','CALLED','IN_PROGRESS')", [T.orgId]))).rows) await w.db.system((c) => c.query("update queue_tickets set state='CANCELLED' where id=$1", [t.id]));
  const a = ok(await J(T, "ROUTINE")), b = ok(await J(T, "ROUTINE")); const first = ok(await C(T, "bd-1")); ok(await E(T, first.id, "start")); w.clock.t += 25 * 60_000; ok(await E(T, first.id, "done"));
  const board = ok(await w.call(who.viewer(T.orgId), "GET", "/v1/queue/board")); assert.equal(board.averageMinutes, 25); assert.deepEqual(board.waiting.map((x: any) => [x.position, x.estimatedWaitMinutes]), [[1, 0]]);
  const text = JSON.stringify(board); for (const secret of [T.patient, a.ticketId, b.ticketId]) assert.ok(!text.includes(secret), `board leaked ${secret}`);
});

test("numbering restarts every local day (Cairo time, not UTC) and another clinic never sees these tickets", async () => {
  w.clock.t = Date.parse("2027-03-10T21:30:00Z"); const late = ok(await J(S, "ROUTINE")); w.clock.t = Date.parse("2027-03-10T22:30:00Z"); const next = ok(await J(S, "ROUTINE"));
  const rows = (await w.db.system((c) => c.query("select id, day::text d, seq from queue_tickets where id = any($1)", [[late.ticketId, next.ticketId]]))).rows; const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by[late.ticketId].d, "2027-03-10"); assert.equal(by[next.ticketId].d, "2027-03-11"); assert.equal(by[next.ticketId].seq, 1);
  assert.equal((await w.call(who.viewer(T.orgId), "GET", `/v1/queue/tickets/${late.ticketId}`)).status, 404);
});
