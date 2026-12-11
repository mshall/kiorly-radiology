// S01 online self-booking (Radiology side): a hold occupies the machine (database exclusion constraint), blocks bookings and other holds, becomes the
// booking when confirmed (same transaction), stops blocking once run out (swept), records a deposit due (never charged), and emits the 1.56.0 contract events.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who, slot } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ho" }); await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US"], "test"); });
after(async () => { await w.close(); });
const rec = () => who.reception(S.orgId);
const outbox = async (name: string) => (await w.db.system((c) => c.query("select event->'payload' p, status from outbox where org_id=$1 and event->>'name'=$2 order by id", [S.orgId, name]))).rows;

test("a hold blocks the slot for everyone else; the same patient's booking with the hold takes it; events and deposit recorded", async () => {
  await w.app.setConfig(who.admin(S.orgId), "booking_deposit", { kind: "PERCENT", percent: 25 }, "deposit recorded for online bookings");
  const t = slot("10");
  const h = await w.app.placeBookingHold(rec(), { serviceId: S.usService, equipmentId: S.us, ...{ start: t.start, end: t.end }, patientKey: S.patientKey, channel: "STAFF" });
  assert.equal(h.depositRequiredMinor, 10000); assert.equal(h.depositCharged, false); assert.equal(Date.parse(h.holdExpiresAt) - Date.parse(w.now()), 10 * 60_000);
  await rejectsCode(w.app.placeBookingHold(rec(), { serviceId: S.usService, equipmentId: S.us, start: t.start, end: t.end }), "SLOT_TAKEN");
  await assert.rejects(w.app.createBooking(rec(), { serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, start: t.start, end: t.end }), (e: any) => ["SLOT_UNAVAILABLE", "SLOT_TAKEN"].includes(e.code) || e.code === "23P01");
  const other = await w.app.registerPatient(rec(), { fullName: "Other Synthetic", sex: "F" as const, dob: "1991-01-01", phone: `0101${Math.floor(Math.random() * 1e7)}` });
  await rejectsCode(w.app.createBooking(rec(), { serviceId: S.usService, patientKey: other.patientKey, equipmentId: S.us, start: t.start, end: t.end, holdId: h.holdId }), "HOLD_MISMATCH");
  const b = await w.app.createBooking(rec(), { serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, start: t.start, end: t.end, holdId: h.holdId });
  assert.ok(b.bookingId);
  const got = await w.app.getBookingHold(rec(), h.holdId); assert.equal(got.state, "CONFIRMED"); assert.equal(got.bookingRef, b.bookingId);
  const held = await outbox("VerticalBookingHeld"); assert.equal(held.length, 1); assert.equal(held[0].p.depositRequiredMinor, 10000); assert.equal(held[0].status, "SENT", "local only: no Kiorly receiver yet");
  assert.deepEqual((await outbox("VerticalBookingHoldResolved")).map((r: any) => r.p.outcome), ["CONFIRMED"]);
  await rejectsCode(w.app.releaseBookingHold(rec(), h.holdId), "INVALID_TRANSITION");
});

test("a hold that ran out stops blocking (swept on the next placement) and is recorded EXPIRED; a released hold frees the slot at once", async () => {
  const t = slot("11");
  const h = await w.app.placeBookingHold(rec(), { serviceId: S.usService, equipmentId: S.us, start: t.start, end: t.end, holdMinutes: 5 });
  w.clock.t += 6 * 60_000;
  const h2 = await w.app.placeBookingHold(rec(), { serviceId: S.usService, equipmentId: S.us, start: t.start, end: t.end });
  assert.equal((await w.app.getBookingHold(rec(), h.holdId)).state, "EXPIRED");
  await rejectsCode(w.app.createBooking(rec(), { serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, start: t.start, end: t.end, holdId: h.holdId }), "HOLD_EXPIRED");
  assert.equal((await w.app.releaseBookingHold(rec(), h2.holdId)).state, "RELEASED");
  assert.ok((await w.app.createBooking(rec(), { serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, start: t.start, end: t.end })).bookingId, "free again");
  assert.ok((await outbox("VerticalBookingHoldResolved")).some((r: any) => r.p.outcome === "EXPIRED"));
  await rejectsCode(w.app.placeBookingHold(rec(), { serviceId: S.usService, equipmentId: S.us, start: t.start, end: t.end }), "SLOT_TAKEN", );
});

test("input and switches: a hold in the past, longer than 30 minutes or on a machine that cannot do the service is refused; switched off = FEATURE_DISABLED", async () => {
  const t = slot("12");
  await rejectsCode(w.app.placeBookingHold(rec(), { serviceId: S.usService, equipmentId: S.us, start: t.start, end: t.end, holdMinutes: 45 }), "INVALID_INPUT");
  await rejectsCode(w.app.placeBookingHold(rec(), { serviceId: S.usService, equipmentId: S.ct, start: t.start, end: t.end }), "SLOT_UNAVAILABLE");
  await rejectsCode(w.app.placeBookingHold(rec(), { serviceId: S.usService, equipmentId: S.us, start: "2020-01-01T08:00:00.000Z", end: "2020-01-01T08:30:00.000Z" }), "SLOT_NOT_BOOKABLE");
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" }, disabled: ["radiology.online_booking"] }, "off");
  await rejectsCode(w.app.placeBookingHold(rec(), { serviceId: S.usService, equipmentId: S.us, start: t.start, end: t.end }), "FEATURE_DISABLED");
});
