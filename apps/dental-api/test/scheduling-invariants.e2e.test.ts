// E13 Scheduling: resource invariants for chairs and dentists, checked from the stored appointments: a chair is never double-used or short of its turnover, a dentist is never in two
// places, whatever the interleaving; one winner among parallel requests; cancel and reschedule release the resource.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, iso, ok, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let n = 0;
const fd = (o: string) => ({ ...who.viewer(o), userId: "fd-1", permissions: ["dental.view", "dental.front_desk", "dental.admin"] });
const rng = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const appt = (chairId: string, dentistId: string, start: string, mins: number, patientRef = S.patient) => w.call(fd(S.orgId), "POST", "/v1/appointments", { appointmentId: `ap-${++n}`, patientRef, chairId, dentistId, reason: "visit", start, end: new Date(Date.parse(start) + mins * 60000).toISOString() });
before(async () => { w = await createWorld(); S = await buildSite(w, { label: "dsc" }); ok(await w.call(who.admin(S.orgId), "POST", "/v1/chairs", { chairId: "chair2", branchId: "b1", label: "Chair 2" })); ok(await w.call(who.admin(S.orgId), "POST", "/v1/chairs", { chairId: "chair3", branchId: "b1", label: "Chair 3" })); });
after(async () => { await w.close(); });

async function violations(): Promise<string[]> {
  const v: string[] = []; const live = (await w.db.system((c) => c.query("select id, chair_id, dentist_id, starts_at, ends_at from appointments where org_id=$1 and state in ('BOOKED','CONFIRMED','CHECKED_IN','IN_CHAIR') order by starts_at", [S.orgId]))).rows;
  for (const key of ["dentist_id", "chair_id"] as const) {
    const groups = new Map<string, typeof live>(); for (const r of live) groups.set(r[key] as string, [...(groups.get(r[key] as string) ?? []), r]);
    for (const [id, rows] of groups) for (let i = 1; i < rows.length; i++) { const a = rows[i - 1]!, b = rows[i]!; const gap = (new Date(b.starts_at).getTime() - new Date(a.ends_at).getTime()) / 60000; if (gap < (key === "chair_id" ? 15 : 0)) v.push(`${key} ${id}: ${a.id} -> ${b.id} gap ${gap} min`); }
  }
  return v;
}

test("six parallel requests for one chair and one time: exactly one wins", async () => {
  const res = await Promise.all(Array.from({ length: 6 }, () => appt("chair1", "dr-1", iso("09", "00", "2027-02-20"), 30)));
  assert.equal(res.filter((r) => r.status === 200).length, 1, JSON.stringify(res.map((r) => r.body.code))); for (const r of res) if (r.status !== 200) assert.equal(r.body.code, "SLOT_UNAVAILABLE");
  assert.deepEqual(await violations(), []);
});

test("one dentist cannot be in two chairs at once, also when the requests race", async () => {
  const day = "2027-02-21"; const res = await Promise.all(["chair1", "chair2", "chair3"].map((c) => appt(c, "dr-race", iso("10", "00", day), 30)));
  assert.equal(res.filter((r) => r.status === 200).length, 1, `the same dentist was booked into ${res.filter((r) => r.status === 200).length} chairs at once: ${JSON.stringify(res.map((r) => r.body.code ?? "ok"))}`);
  assert.deepEqual(await violations(), []);
});

test("chair turnover: back-to-back is refused inside the 15-minute turnover and allowed outside it", async () => {
  const day = "2027-02-22"; ok(await appt("chair1", "dr-1", iso("09", "00", day), 30));
  assert.equal((await appt("chair1", "dr-2", iso("09", "40", day), 20)).body.code, "SLOT_UNAVAILABLE"); assert.equal((await appt("chair1", "dr-2", iso("08", "20", day), 30)).body.code, "SLOT_UNAVAILABLE");
  ok(await appt("chair1", "dr-2", iso("09", "45", day), 20)); ok(await appt("chair1", "dr-2", iso("08", "15", day), 30)); assert.deepEqual(await violations(), []);
});

test("seeded random load (3 chairs, 3 dentists, 150 attempts in parallel batches): whatever was accepted, no chair or dentist is ever double-used", async () => {
  const rand = rng(777); const day = "2027-02-23"; let accepted = 0;
  for (let batch = 0; batch < 15; batch++) {
    const out = await Promise.all(Array.from({ length: 10 }, () => appt(`chair${1 + Math.floor(rand() * 3)}`, `dr-${1 + Math.floor(rand() * 3)}`, iso(String(7 + Math.floor(rand() * 11)).padStart(2, "0"), String(Math.floor(rand() * 4) * 15).padStart(2, "0"), day), 15 + Math.floor(rand() * 3) * 15)));
    for (const r of out) { assert.ok(r.status === 200 || r.body.code === "SLOT_UNAVAILABLE", JSON.stringify(r.body)); if (r.status === 200) accepted++; }
  }
  assert.ok(accepted >= 12, `only ${accepted} accepted`); assert.deepEqual(await violations(), []);
});

test("cancel frees the chair and the dentist at once; a reschedule moves both", async () => {
  const day = "2027-02-24"; const a = ok(await appt("chair1", "dr-1", iso("09", "00", day), 30)); const f = fd(S.orgId);
  assert.equal((await appt("chair1", "dr-1", iso("09", "10", day), 30)).body.code, "SLOT_UNAVAILABLE");
  ok(await w.call(f, "POST", `/v1/appointments/${a.id ?? a.appointmentId}/events/cancel`, {})); ok(await appt("chair1", "dr-1", iso("09", "10", day), 30));
  const b = ok(await appt("chair2", "dr-3", iso("11", "00", day), 30)); ok(await w.call(f, "POST", `/v1/appointments/${b.id ?? b.appointmentId}/reschedule`, { newAppointmentId: `moved-${++n}`, start: iso("13", "00", day), end: iso("13", "30", day) }));
  ok(await appt("chair2", "dr-3", iso("11", "00", day), 30)); assert.deepEqual(await violations(), []);
});
