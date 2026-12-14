// Enterprise §29: exam-room occupancy is enforced by the booking service (not only by the pure domain function). Two different machines in one room
// cannot hold overlapping slots; the same machines in different rooms (or no room) can; cancelling frees the room; a parallel race has exactly one winner.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
const rec = (o: string) => who.reception(o);
const at = (hh: number, mm = 0) => new Date(`2027-03-01T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00.000Z`).toISOString();
const book = (equipmentId: string, start: string, mins: number, id?: string) => w.app.createBooking(rec(S.orgId), { ...(id ? { bookingId: id } : {}), serviceId: S.usService, patientKey: S.patientKey, equipmentId, start, end: new Date(Date.parse(start) + mins * 60000).toISOString() });
const addUs = (id: string, roomId?: string) => w.app.addEquipment(who.admin(S.orgId), { id, branchId: S.branchId, name: id, modalities: ["US"], ...(roomId ? { roomId } : {}) });

before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "room" });
  await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US"], "test");
  await addUs(`${S.orgId}_a1`, "room-A"); await addUs(`${S.orgId}_a2`, "room-A"); await addUs(`${S.orgId}_b1`, "room-B"); await addUs(`${S.orgId}_n1`);
});
after(async () => { await w.close(); });
const eq = (s: string) => `${S.orgId}_${s}`;

test("two different machines in the same room cannot be booked in overlapping windows (ROOM_UNAVAILABLE, ROOM_CONFLICT)", async () => {
  await book(eq("a1"), at(9), 30);
  const e = await rejectsCode(book(eq("a2"), at(9, 15), 30), "ROOM_UNAVAILABLE");
  assert.match(String(e.message ?? ""), /ROOM_CONFLICT/);
});

test("the same time on a machine in another room, or in no room, is fine; the same room later is fine", async () => {
  await book(eq("b1"), at(9), 30); await book(eq("n1"), at(9), 30); await book(eq("a2"), at(11), 30);
});

test("cancelling the booking frees the room for the other machine", async () => {
  const b = (await book(eq("a1"), at(14), 30)).bookingId;
  await rejectsCode(book(eq("a2"), at(14), 30), "ROOM_UNAVAILABLE");
  await w.app.bookingEvent(rec(S.orgId), b, "cancel", "k-cancel-room");
  await book(eq("a2"), at(14), 30);
});

test("parallel requests for one room from two machines: exactly one wins; stored slots never overlap within a room", async () => {
  const res = await Promise.allSettled(["a1", "a2", "a1", "a2"].map((m) => book(eq(m), at(16), 30)));
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
  for (const r of res) if (r.status === "rejected") assert.ok(["ROOM_UNAVAILABLE", "SLOT_UNAVAILABLE"].includes((r.reason as { code?: string }).code ?? ""));
  const overlaps = (await w.db.system((c) => c.query("select count(*) n from equipment_slots a join equipment_slots b on a.room_id=b.room_id and a.id<b.id and a.active and b.active and a.during && b.during where a.org_id=$1", [S.orgId]))).rows[0].n;
  assert.equal(Number(overlaps), 0);
});
