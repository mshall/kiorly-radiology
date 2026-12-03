import test from "node:test";
import assert from "node:assert/strict";
import { effectiveFlags } from "../src/core.ts";

// G-P1-04: Dental flags are evaluated by the shared @kiorex/engines flagGate (same rules as every product).
test("a launch-locked flag is on only with gate evidence; an ordinary flag follows its row, else the manifest default; undeclared keys keep the row", () => {
  assert.equal(effectiveFlags([{ key: "dental.marketplace", enabled: true, gate_evidence: null }]).has("dental.marketplace"), false, "launch-locked without evidence stays off");
  assert.equal(effectiveFlags([{ key: "dental.marketplace", enabled: true, gate_evidence: "GATE-1" }]).has("dental.marketplace"), true);
  assert.equal(effectiveFlags([{ key: "dental.marketplace", enabled: false, gate_evidence: "GATE-1" }]).has("dental.marketplace"), false);
  assert.equal(effectiveFlags([{ key: "dental.custom_future", enabled: true }]).has("dental.custom_future"), true);
});
