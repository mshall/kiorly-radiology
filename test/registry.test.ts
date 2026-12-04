// Registry check: the Radiology manifest registers in a KVF registry, in dependency order, with no event collision, and passes conformance.
// Kiorly Dental moved to kiorly-dental (ADR-107) and runs the same check there against the KVF version it pins; event names stay namespaced.
import test from "node:test";
import assert from "node:assert/strict";
import { VerticalRegistry, runConformance } from "@kiorly/vertical-framework";
import { radiologyManifest } from "@kiorly/radiology-domain";

test("radiology registers without collisions and passes conformance", () => {
  const r = new VerticalRegistry();
  r.register(radiologyManifest);
  assert.deepEqual(r.resolveOrder(), ["radiology"]);
  assert.deepEqual(r.crossCheck(), []);
  const c = runConformance(radiologyManifest); assert.ok(c.passed, c.failures.join("; "));
});
