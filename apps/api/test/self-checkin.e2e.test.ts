// S23 QR self check-in: a signed code bound to organisation, branch and booking checks the patient in from two hours before to one hour after the start,
// gives a queue ticket when the waiting-room queue is on, answers only the last four characters and the ticket; forged, foreign, early and late codes refused.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

const SECRET = "self-checkin-secret-0123456789abcdef";
let w: World; let S: Site; let T: Site;
const BASE = ["radiology.enabled", "radiology.marketplace"], EV = { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" };
const flags = (o: { queue?: boolean; disabled?: string[] }) => w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: [...BASE, ...(o.queue ? ["radiology.queue"] : [])], gateEvidence: { ...EV, "radiology.queue": "FD-test synthetic" }, disabled: o.disabled ?? [] }, "test flags");
before(async () => {
  w = await createWorld(() => ({ checkinSecret: SECRET }) as never);
  S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ci" }); T = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "cj" });
  await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US"], "walk-in US");
});
after(async () => { await w?.close(); });
async function book(start: string) {
  const b: any = await w.app.createBooking(who.reception(S.orgId), { serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, start, end: new Date(Date.parse(start) + 1_800_000).toISOString() });
  const id = b.bookingId as string; const st = (await w.db.system((c) => c.query("select state from bookings where id=$1", [id]))).rows[0].state;
  if (st !== "CONFIRMED") await w.app.bookingEvent(who.reception(S.orgId), id, "confirm", `c-${id}`);
  return id;
}

test("a code checks in once inside the window and gives a ticket; repeat scans answer the same; nothing personal in the answer", async () => {
  await flags({ queue: true });
  const id = await book("2027-01-12T09:00:00.000Z");
  w.clock.t = Date.parse("2027-01-12T06:00:00.000Z");
  const { code, branchId } = await w.app.issueCheckinCode(who.reception(S.orgId), id);
  await rejectsCode(w.app.selfCheckin(S.orgId, branchId, code), "CHECKIN_TOO_EARLY");
  w.clock.t = Date.parse("2027-01-12T08:30:00.000Z");
  const r = await w.app.selfCheckin(S.orgId, branchId, code);
  assert.deepEqual(Object.keys(r).sort(), ["checkedIn", "ref", "ticket"]); assert.equal(r.ref, id.slice(-4)); assert.match(r.ticket!.label, /^U-\d{3}$/); assert.equal(r.ticket!.position, 1);
  assert.equal((await w.db.system((c) => c.query("select state from bookings where id=$1", [id]))).rows[0].state, "CHECKED_IN");
  const again = await w.app.selfCheckin(S.orgId, branchId, code); assert.equal(again.ticket?.label, r.ticket!.label, "same ticket, no second one");
  assert.equal(Number((await w.db.system((c) => c.query("select count(*) n from queue_tickets where booking_id=$1", [id]))).rows[0].n), 1);
});

test("forged, other-centre, other-branch and late codes are refused; switched off or no secret refuses", async () => {
  const id = await book("2027-01-12T11:00:00.000Z");
  w.clock.t = Date.parse("2027-01-12T10:00:00.000Z");
  const { code, branchId } = await w.app.issueCheckinCode(who.reception(S.orgId), id);
  await rejectsCode(w.app.selfCheckin(S.orgId, branchId, code.slice(0, -2) + "xx"), "CHECKIN_INVALID");
  await rejectsCode(w.app.selfCheckin(T.orgId, branchId, code), "CHECKIN_INVALID");
  await rejectsCode(w.app.selfCheckin(S.orgId, "elsewhere", code), "CHECKIN_INVALID");
  w.clock.t = Date.parse("2027-01-12T12:30:00.000Z"); await rejectsCode(w.app.selfCheckin(S.orgId, branchId, code), "CHECKIN_TOO_LATE");
  w.clock.t = Date.parse("2027-01-12T10:00:00.000Z");
  await flags({ queue: true, disabled: ["radiology.self_checkin"] });
  await rejectsCode(w.app.selfCheckin(S.orgId, branchId, code), "FEATURE_DISABLED"); await rejectsCode(w.app.issueCheckinCode(who.reception(S.orgId), id), "FEATURE_DISABLED");
  await flags({ queue: true });
  const w2 = await createWorld(); try { await rejectsCode(w2.app.selfCheckin(S.orgId, branchId, code), "NOT_CONFIGURED"); } finally { await w2.close(); }
});
