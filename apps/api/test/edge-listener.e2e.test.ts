// R07: the gateway's DICOM listener may start only when radiology.edge_gateway is on (launch-locked: switched on with gate evidence, after a modality
// validation record exists). Default OFF; only the gateway service identity can ask.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "gw" }); });
after(async () => { await w.close(); });
const gw = () => ({ userId: "edge-gw-1", orgId: S.orgId, role: "SERVICE", permissions: ["radiology.gateway"], departmentIds: "*" } as never);

test("listener status: OFF by default, ON only with gate evidence, refused to anyone but the gateway identity", async () => {
  assert.deepEqual(await w.app.gatewayListenerStatus(gw()), { enabled: false });
  await rejectsCode(w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.edge_gateway"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" } }, "no evidence"), "LAUNCH_LOCKED_NEEDS_GATE_EVIDENCE");
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.edge_gateway"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2", "radiology.edge_gateway": "MODALITY-VALIDATION-REC-1 (synthetic)" } }, "validated");
  assert.deepEqual(await w.app.gatewayListenerStatus(gw()), { enabled: true });
  await rejectsCode(w.app.gatewayListenerStatus(who.reception(S.orgId)), "FORBIDDEN");
});
