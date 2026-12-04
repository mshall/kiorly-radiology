// S11 equipment register on KVF assets: a lapsed blocking calibration takes the machine out of booking until it is recorded; planned downtime keeps
// bookings off its window (refused while bookings sit in it); a breakdown lists the affected bookings and closing it returns the machine to service.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
const adm = () => who.admin(S.orgId), rec = () => who.reception(S.orgId);
const status = async () => (await w.db.system((c) => c.query("select status from equipment where id=$1", [S.us]))).rows[0].status as string;
const book = (start: string) => w.app.createBooking(rec(), { serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, start, end: new Date(Date.parse(start) + 1_800_000).toISOString() });
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "eqp" }); await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US"], "walk-in"); w.clock.t = Date.parse("2027-01-12T06:00:00.000Z"); });
after(async () => { await w?.close(); });

test("a lapsed blocking calibration blocks booking until it is recorded; due states on the board", async () => {
  await rejectsCode(w.app.setEquipmentAsset(adm(), S.us, { category: "ULTRASOUND", schedules: [{ kind: "CALIBRATION", everyDays: 0 }] }), "INVALID_INPUT");
  await rejectsCode(w.app.setEquipmentAsset(rec(), S.us, { category: "ULTRASOUND", schedules: [] }), "FORBIDDEN");
  const r = await w.app.setEquipmentAsset(adm(), S.us, { category: "ULTRASOUND", serialNumber: "SYN-001", schedules: [{ kind: "CALIBRATION", everyDays: 365, blocksWhenLapsed: true, lastDoneOn: "2025-12-01" }, { kind: "SERVICE", everyDays: 180, lastDoneOn: "2026-12-20" }] });
  assert.equal(r.status, "CALIBRATION_LAPSED"); assert.equal(r.due.find((m: any) => m.kind === "CALIBRATION")!.state, "OVERDUE");
  await assert.rejects(book("2027-01-12T10:00:00.000Z"));
  const board = await w.app.equipmentBoard(rec()); assert.ok(board.attention.includes(S.us));
  await rejectsCode(w.app.recordEquipmentMaintenance(adm(), S.us, { kind: "CALIBRATION", doneOn: "2027-02-01" }), "INVALID_INPUT");
  const ok = await w.app.recordEquipmentMaintenance(adm(), S.us, { kind: "CALIBRATION", doneOn: "2027-01-11", certificateRef: "SYN-CERT-1" });
  assert.equal(ok.status, "IN_SERVICE"); assert.equal(await status(), "IN_SERVICE");
  await book("2027-01-12T10:00:00.000Z");
});

test("planned downtime is refused over a booking, then keeps bookings off its window; ending it early frees the rest", async () => {
  const c = await rejectsCode(w.app.openEquipmentDowntime(adm(), S.us, { reason: "vendor service", startsAt: "2027-01-12T09:00:00.000Z", endsAt: "2027-01-12T12:00:00.000Z" }), "DOWNTIME_CONFLICT");
  assert.equal((c.details as { bookings: string[] }).bookings.length, 1);
  const dt = await w.app.openEquipmentDowntime(adm(), S.us, { reason: "vendor service", startsAt: "2027-01-12T13:00:00.000Z", endsAt: "2027-01-12T16:00:00.000Z" });
  await assert.rejects(book("2027-01-12T14:00:00.000Z"), "the window is taken");
  await w.app.closeEquipmentDowntime(adm(), dt.downtimeId);
  await book("2027-01-12T14:00:00.000Z");
});

test("a breakdown lists the affected bookings and takes the machine out of service; closing it returns it", async () => {
  const b = await w.app.openEquipmentDowntime(adm(), S.us, { reason: "probe failure" });
  assert.equal(b.planned, false); assert.ok(b.affectedBookings.length >= 2); assert.equal(await status(), "OUT_OF_SERVICE");
  await rejectsCode(w.app.openEquipmentDowntime(adm(), S.us, { reason: "again" }), "ALREADY_DOWN");
  await assert.rejects(book("2027-01-13T10:00:00.000Z"));
  const closed = await w.app.closeEquipmentDowntime(adm(), b.downtimeId); assert.equal(closed.status, "IN_SERVICE");
  await book("2027-01-13T10:00:00.000Z");
});
