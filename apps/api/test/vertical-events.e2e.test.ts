// Contracts 1.59.0 vertical events: Radiology queues VerticalBookingHeld (and the other three) for Kiorex only when KX_EMIT_VERTICAL_EVENTS=true and the
// centre is connected; by default they stay in the local outbox (LOCAL_ONLY, status SENT) and the hold itself is unaffected.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, slot, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { emitVerticalEvents, verticalRouted } from "../src/wire.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "vev" }); await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US"], "test"); });
after(async () => { delete process.env.KX_EMIT_VERTICAL_EVENTS; await w?.close(); });
const held = async () => (await w.db.system((c) => c.query("select status from outbox where org_id=$1 and event->>'name'='VerticalBookingHeld' order by id", [S.orgId]))).rows.map((r) => r.status as string);

test("the switch reads only an explicit true", () => {
  assert.equal(emitVerticalEvents({}), false); assert.equal(emitVerticalEvents({ KX_EMIT_VERTICAL_EVENTS: "1" }), false); assert.equal(emitVerticalEvents({ KX_EMIT_VERTICAL_EVENTS: " TRUE " }), true);
  assert.deepEqual([...verticalRouted({ KX_EMIT_VERTICAL_EVENTS: "true" })].sort(), ["FormSubmitted", "InsuranceClaimStateChanged", "VerticalBookingHeld", "VerticalBookingHoldResolved"]);
});
test("off (default): local only; on: queued for Kiorex; the hold is placed either way", async () => {
  delete process.env.KX_EMIT_VERTICAL_EVENTS;
  const a = slot("10"); await w.app.placeBookingHold(who.reception(S.orgId), { serviceId: S.usService, equipmentId: S.us, start: a.start, end: a.end, patientKey: S.patientKey, channel: "STAFF" });
  assert.deepEqual(await held(), ["SENT"]);
  process.env.KX_EMIT_VERTICAL_EVENTS = "true";
  const b = slot("11"); await w.app.placeBookingHold(who.reception(S.orgId), { serviceId: S.usService, equipmentId: S.us, start: b.start, end: b.end, patientKey: S.patientKey, channel: "STAFF" });
  assert.deepEqual(await held(), ["SENT", "PENDING"]);
});
