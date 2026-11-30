import test from "node:test";
import assert from "node:assert/strict";
import { runConformance, validateManifest, resolveOperatingMode, VerticalRegistry } from "@kiorly/vertical-framework";
import { dentalManifest } from "../src/manifest.ts";

test("dental passes the standard vertical conformance suite (four operating modes)", () => {
  assert.deepEqual(validateManifest(dentalManifest), []);
  const r = runConformance(dentalManifest);
  if (!r.passed) throw new Error(r.failures.join("\n"));
  assert.ok(r.checks >= 60, `ran ${r.checks} checks`);
});

test("BUILD status: every flag off and launch-locked, clinical AI disabled, no validated hardware claim", () => {
  assert.equal(dentalManifest.status, "BUILD");
  assert.ok(dentalManifest.featureFlags.every((f) => !f.defaultOn && f.launchLocked && f.key.startsWith("dental.")));
  assert.equal(dentalManifest.safety.clinicalAiDefault, "DISABLED");
  assert.ok(dentalManifest.integrations.every((i) => i.validationStatus === "SIMULATED" || i.validationStatus === "NOT_VALIDATED"));
});

test("the four modes resolve as specified: department shares host registry and billing, standalone owns them, disconnected never markets", () => {
  const base = { country: "EG", grantedEntitlements: dentalManifest.entitlements.map((e) => e.key), enabledFlags: dentalManifest.featureFlags.map((f) => f.key), hostOrganizationVerticals: ["clinic"], marketplaceSwitches: { organization: true, branch: true, department: true, service: true }, kiorexReachable: true };
  const ind = resolveOperatingMode(dentalManifest, { ...base, structure: "INDEPENDENT_ORGANIZATION", kiorex: "CONNECTED" });
  const dep = resolveOperatingMode(dentalManifest, { ...base, structure: "INTEGRATED_DEPARTMENT", kiorex: "DISCONNECTED" });
  assert.equal(ind.patientRegistry, "OWN"); assert.equal(ind.marketplaceActive, true);
  assert.equal(dep.patientRegistry, "HOST_ORGANIZATION_SHARED"); assert.equal(dep.billing, "HOST_CONSOLIDATABLE"); assert.equal(dep.marketplaceActive, false);
  assert.ok(dep.effectiveCapabilities.includes("specialty-charting"));
  const noHost = resolveOperatingMode(dentalManifest, { ...base, structure: "INTEGRATED_DEPARTMENT", kiorex: "CONNECTED", hostOrganizationVerticals: [] });
  assert.ok(noHost.unavailableReasons.includes("NO_HOST_ORGANIZATION"));
});

test("registers in the controlled registry (cross-vertical collisions are checked at the repo root, test/registry.test.ts)", () => {
  const r = new VerticalRegistry(); r.register(dentalManifest);
  assert.deepEqual(r.resolveOrder(), ["dental"]);
  assert.deepEqual(r.crossCheck(), []);
});
