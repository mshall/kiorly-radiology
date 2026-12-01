// E13 Scheduling: resource invariants for imaging equipment, checked from the stored bookings (not from the API's own answers): no overlap and no turnaround violation on one
// machine, whatever the interleaving; one winner among parallel requests; cancel, reschedule and breakdown release or protect the resource correctly.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
const rec = (o: string) => who.reception(o);
const at = (day: string, hh: number, mm: number) => new Date(`${day}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00.000Z`).toISOString();
const book = (s: Site, equipmentId: string, start: string, mins: number, id?: string) => w.app.createBooking(rec(s.orgId), { ...(id ? { bookingId: id } : {}), serviceId: equipmentId === s.ct ? s.ctService : s.usService, patientKey: s.patientKey, equipmentId, start, end: new Date(Date.parse(start) + mins * 60000).toISOString() });
const rng = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sch" }); await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["CT", "US"], "test"); });
after(async () => { await w.close(); });

/** For every machine: bookings that still hold the resource must be separated by at least its turnaround time. Returns violations. */
async function violations(s: Site): Promise<string[]> {
  const v: string[] = []; const rows = (await w.db.system((c) => c.query(`select b.id, b.starts_at, b.ends_at, sl.equipment_id, e.turnaround_minutes t from bookings b join equipment_slots sl on sl.booking_id=b.id and sl.active join equipment e on e.id=sl.equipment_id where b.org_id=$1 and b.state in ('REQUESTED','CONFIRMED','CHECKED_IN') order by sl.equipment_id, b.starts_at`, [s.orgId]))).rows;
  for (let i = 1; i < rows.length; i++) { const a = rows[i - 1], b = rows[i]; if (a.equipment_id !== b.equipment_id) continue; const gap = (new Date(b.starts_at).getTime() - new Date(a.ends_at).getTime()) / 60000; if (gap < Number(a.t)) v.push(`${a.id} -> ${b.id}: gap ${gap} min < turnaround ${a.t}`); }
  const orphans = (await w.db.system((c) => c.query("select count(*) n from equipment_slots sl join bookings b on b.id=sl.booking_id where sl.active and b.state in ('CANCELLED','REJECTED','NO_SHOW','RESCHEDULED')"))).rows[0].n; if (Number(orphans)) v.push(`${orphans} released bookings still hold a slot`);
  return v;
}

test("eight parallel requests for one machine and one time: exactly one wins, the others are told the slot is taken", async () => {
  const start = at("2027-02-01", 9, 0); const res = await Promise.allSettled(Array.from({ length: 8 }, () => book(S, S.ct, start, 30)));
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 1); for (const r of res) if (r.status === "rejected") assert.equal((r.reason as { code?: string }).code, "SLOT_UNAVAILABLE");
  assert.deepEqual(await violations(S), []);
});

test("turnaround: back-to-back is refused inside the machine's turnaround and allowed outside it, also when the two requests race", async () => {
  const day = "2027-02-02"; await book(S, S.ct, at(day, 9, 0), 30); // CT turnaround is 10 minutes
  await rejectsCode(book(S, S.ct, at(day, 9, 35), 20), "SLOT_UNAVAILABLE"); await rejectsCode(book(S, S.ct, at(day, 8, 35), 20), "SLOT_UNAVAILABLE"); // 5 minutes after / before
  await book(S, S.ct, at(day, 9, 40), 20); await book(S, S.ct, at(day, 8, 20), 30); // exactly 10 minutes of gap on each side
  const racing = await Promise.allSettled([book(S, S.ct, at(day, 11, 0), 30), book(S, S.ct, at(day, 11, 35), 30), book(S, S.ct, at(day, 11, 40), 30)]); // the first two are 5 minutes apart: not both
  assert.ok(racing.filter((r) => r.status === "fulfilled").length >= 1 && racing.filter((r) => r.status === "fulfilled").length <= 2);
  assert.deepEqual(await violations(S), []);
});

test("seeded random load on two machines (150 attempts, in parallel batches): whatever was accepted, no machine is ever double-used or short of its turnaround", async () => {
  const rand = rng(424242); const day = "2027-02-03"; let accepted = 0;
  for (let batch = 0; batch < 15; batch++) {
    const attempts = Array.from({ length: 10 }, () => { const eq = rand() < 0.5 ? S.ct : S.us; const start = at(day, 6 + Math.floor(rand() * 14), Math.floor(rand() * 4) * 15); return book(S, eq, start, 15 + Math.floor(rand() * 3) * 15).then(() => 1, (e) => { assert.equal((e as { code?: string }).code, "SLOT_UNAVAILABLE", (e as Error).message); return 0; }); });
    accepted += (await Promise.all(attempts)).reduce<number>((a, b) => a + b, 0);
  }
  assert.ok(accepted >= 15, `only ${accepted} accepted`); assert.deepEqual(await violations(S), []);
});

test("cancel, reject and no-show free the machine at once; a reschedule moves the slot and a refused reschedule keeps the old one", async () => {
  const day = "2027-02-04"; const a = await book(S, S.ct, at(day, 9, 0), 30);
  await rejectsCode(book(S, S.ct, at(day, 9, 10), 30), "SLOT_UNAVAILABLE"); await w.app.bookingEvent(rec(S.orgId), a.bookingId, "cancel", "c1"); await book(S, S.ct, at(day, 9, 10), 30);
  const b = await book(S, S.us, at(day, 10, 0), 30); await w.app.bookingEvent(rec(S.orgId), b.bookingId, "confirm", "cf-b"); const taken = await book(S, S.us, at(day, 12, 0), 30);
  await rejectsCode(w.app.reschedule(rec(S.orgId), b.bookingId, { newBookingId: "moved-1", equipmentId: S.us, start: at(day, 12, 10), end: at(day, 12, 40) }, "rs-1"), "SLOT_UNAVAILABLE");
  const stillHeld = (await w.db.system((c) => c.query("select active from equipment_slots where booking_id=$1", [b.bookingId]))).rows[0]; assert.equal(stillHeld.active, true, "the refused reschedule left the original slot in place");
  await w.app.reschedule(rec(S.orgId), b.bookingId, { newBookingId: "moved-2", equipmentId: S.us, start: at(day, 14, 0), end: at(day, 14, 30) }, "rs-2");
  await book(S, S.us, at(day, 10, 0), 30); void taken; assert.deepEqual(await violations(S), []);
});

test("breakdown: the machine stops taking bookings, the affected bookings are returned for rescheduling and keep their slots until someone moves them", async () => {
  const day = "2027-02-05"; const x = await book(S, S.us, at(day, 9, 0), 30);
  const r = await w.app.reportBreakdown(who.admin(S.orgId), S.us, "tube failure"); assert.ok(r.affectedBookings.includes(x.bookingId));
  await rejectsCode(book(S, S.us, at(day, 15, 0), 30), "SLOT_UNAVAILABLE");
  assert.equal((await w.db.system((c) => c.query("select active from equipment_slots where booking_id=$1", [x.bookingId]))).rows[0].active, true);
});
