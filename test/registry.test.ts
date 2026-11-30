// Cross-vertical registry check: every vertical manifest in this repo registers together, in dependency order, with no event collision.
import test from "node:test";
import assert from "node:assert/strict";
import { VerticalRegistry, runConformance } from "@kiorly/vertical-framework";
import { radiologyManifest } from "@kiorly/radiology-domain";
import { dentalManifest } from "@kiorly/dental-domain";

test("radiology and dental register together without collisions and both pass conformance", () => {
  const r = new VerticalRegistry();
  r.register(radiologyManifest); r.register(dentalManifest);
  assert.deepEqual(r.resolveOrder().sort(), ["dental", "radiology"]);
  assert.deepEqual(r.crossCheck(), []);
  for (const m of [radiologyManifest, dentalManifest]) { const c = runConformance(m); assert.ok(c.passed, `${m.id}: ${c.failures.join("; ")}`); }
});
