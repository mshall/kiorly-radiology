// Contracts 1.64.0 vertical events: Radiology queues VerticalBookingHeld (and the other three) for Kiorex only while the catalogued, launch-locked flag
// radiology.vertical_events is ON for the organisation (gate VE-WC) and the centre is connected; off (the default) they stay in the local outbox
// (LOCAL_ONLY, status SENT) and the hold itself is unaffected. The flag cannot be switched on without gate evidence.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, slot, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { verticalRoutedWhen } from "../src/wire.ts";

let w: World; let S: Site;
const BASE = ["radiology.enabled", "radiology.marketplace"], EV = { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" };
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "vev" }); await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US"], "test"); });
after(async () => { await w?.close(); });
const held = async () => (await w.db.system((c) => c.query("select status from outbox where org_id=$1 and event->>'name'='VerticalBookingHeld' order by id", [S.orgId]))).rows.map((r) => r.status as string);

test("the routed set is the four Radiology vertical events when on, none when off", () => {
  assert.deepEqual([...verticalRoutedWhen(true)].sort(), ["FormSubmitted", "InsuranceClaimStateChanged", "VerticalBookingHeld", "VerticalBookingHoldResolved"]);
  assert.equal(verticalRoutedWhen(false).size, 0);
});
test("off (default): local only; on (with gate evidence): queued for Kiorly; the hold is placed either way", async () => {
  const a = slot("10"); await w.app.placeBookingHold(who.reception(S.orgId), { serviceId: S.usService, equipmentId: S.us, start: a.start, end: a.end, patientKey: S.patientKey, channel: "STAFF" });
  assert.deepEqual(await held(), ["SENT"]);
  await rejectsCode(w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: [...BASE, "radiology.vertical_events"], gateEvidence: EV }, "on without evidence"), "LAUNCH_LOCKED_NEEDS_GATE_EVIDENCE");
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: [...BASE, "radiology.vertical_events"], gateEvidence: { ...EV, "radiology.vertical_events": "VE-WC synthetic test evidence" } }, "on");
  const b = slot("11"); await w.app.placeBookingHold(who.reception(S.orgId), { serviceId: S.usService, equipmentId: S.us, start: b.start, end: b.end, patientKey: S.patientKey, channel: "STAFF" });
  assert.deepEqual(await held(), ["SENT", "PENDING"]);
});
