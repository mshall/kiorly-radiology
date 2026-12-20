import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  VerticalRegistry, ManifestInvalidError, RegistryError, validateManifest, runConformance, resolveOperatingMode,
  marketplaceDecision, renderVerticalScaffold, satisfies, parseSemver, CAPABILITY_IDS,
} from "../src/index.ts";
import type { VerticalManifest, OperatingContext } from "../src/index.ts";
import { referenceVerticalManifest } from "../reference/reference-vertical.ts";

const clone = (m: VerticalManifest): VerticalManifest => structuredClone(m);
/** A BUILD-status version of the reference, so the full conformance path (not the scaffold early exit) is exercised. */
const buildRef = (): VerticalManifest => ({ ...clone(referenceVerticalManifest), status: "BUILD" });
const ctx = (m: VerticalManifest, over: Partial<OperatingContext> = {}): OperatingContext => ({
  structure: "INDEPENDENT_ORGANIZATION", kiorly: "CONNECTED", country: "EG",
  grantedEntitlements: m.entitlements.map((e) => e.key), enabledFlags: m.featureFlags.map((f) => f.key),
  hostOrganizationVerticals: ["clinic"], marketplaceSwitches: { organization: true, branch: true, department: true, service: true }, kiorlyReachable: true, ...over,
});

test("semver ranges", () => {
  assert.equal(satisfies("1.0.0", ">=1.0.0 <2.0.0"), true);
  assert.equal(satisfies("2.0.0", ">=1.0.0 <2.0.0"), false);
  assert.equal(satisfies("1.4.0", "^1.2.0"), true);
  assert.equal(satisfies("0.3.0", "^0.2.0"), false);
  assert.equal(satisfies("1.0.0", "nonsense"), null);
  assert.equal(parseSemver("1.0.0-beta"), null);
});

test("reference vertical manifest is valid and is a SCAFFOLD", () => {
  assert.deepEqual(validateManifest(referenceVerticalManifest), []);
  assert.equal(referenceVerticalManifest.status, "SCAFFOLD");
  assert.ok(referenceVerticalManifest.featureFlags.every((f) => !f.defaultOn && f.launchLocked));
});

test("scaffold vertical is never available, even with every flag, entitlement and switch granted", () => {
  const m = referenceVerticalManifest;
  for (const structure of ["INDEPENDENT_ORGANIZATION", "INTEGRATED_DEPARTMENT"] as const)
    for (const kiorly of ["CONNECTED", "DISCONNECTED"] as const) {
      const r = resolveOperatingMode(m, ctx(m, { structure, kiorly }));
      assert.equal(r.verticalAvailable, false);
      assert.ok(r.unavailableReasons.includes("SCAFFOLD_NEVER_ENABLED"));
      assert.equal(r.marketplaceActive, false);
    }
});

test("conformance passes for a BUILD vertical over all four operating combinations", () => {
  const r = runConformance(buildRef());
  assert.deepEqual(r.failures, []);
  assert.ok(r.checks > 40);
});

test("conformance catches a broken vertical", () => {
  const bad = buildRef(); bad.permissions[0]!.key = "other.view";
  assert.equal(runConformance(bad).passed, false);
});

test("validator rules", () => {
  const codes = (m: VerticalManifest) => validateManifest(m).map((i) => i.code);
  let m = buildRef(); m.capabilities.push("nope" as never); assert.ok(codes(m).includes("UNKNOWN_CAPABILITY"));
  m = buildRef(); m.featureFlags[0]!.defaultOn = true; assert.ok(codes(m).includes("LOCKED_FLAG_ON"));
  m = buildRef(); m.featureFlags[0]!.launchLocked = false; m.featureFlags[0]!.defaultOn = true; assert.ok(codes(m).includes("UNFINISHED_FLAG_ON"));
  m = buildRef(); m.safety.clinicalAiDefault = "ENABLED" as never; assert.ok(codes(m).includes("CLINICAL_AI"));
  m = buildRef(); m.marketplace.requiresProviderVerification = false; assert.ok(codes(m).includes("VERIFICATION_REQUIRED"));
  m = buildRef(); m.marketplace.serviceTypes = ["unknown"]; assert.ok(codes(m).includes("SERVICE_TYPE_UNKNOWN"));
  m = buildRef(); m.frameworkRange = ">=2.0.0"; assert.ok(codes(m).includes("FRAMEWORK_INCOMPATIBLE"));
  m = buildRef(); m.navigation[0]!.permission = "x.y"; assert.ok(codes(m).includes("NAV_PERMISSION"));
  m = buildRef(); m.events[0]!.name = "bad_name"; assert.ok(codes(m).includes("EVENT_NAME"));
  m = buildRef(); m.entitlements = m.entitlements.filter((e) => !e.key.endsWith(".access")); assert.ok(codes(m).includes("ACCESS_ENTITLEMENT"));
  m = buildRef(); m.integrations = [{ id: "x", kind: "dicom", required: false, validationStatus: "HARDWARE_VALIDATED" }]; assert.ok(codes(m).includes("VALIDATION_CLAIM"));
  m = buildRef(); m.capabilities.push("ai-integration"); assert.ok(codes(m).includes("AI_FLAG"));
  m = buildRef(); m.dependsOn = [{ vertical: m.id, range: "^1.0.0" }]; assert.ok(codes(m).includes("DEP_SELF"));
});

test("registry: duplicate, invalid, dependency order, missing, version, cycle, event collision", () => {
  const reg = new VerticalRegistry();
  reg.register(buildRef());
  assert.throws(() => reg.register(buildRef()), (e: unknown) => e instanceof RegistryError && e.code === "DUPLICATE_VERTICAL");
  const bad = buildRef(); bad.id = "BAD ID";
  assert.throws(() => reg.register(bad), ManifestInvalidError);

  const mk = (id: string, deps: VerticalManifest["dependsOn"] = [], ver = "1.0.0"): VerticalManifest => {
    const m = JSON.parse(JSON.stringify(buildRef()).replaceAll("reference-physio", id)) as VerticalManifest;
    m.events = []; m.dependsOn = deps; m.version = ver; return m;
  };
  const r2 = new VerticalRegistry();
  r2.register(mk("b-vert", [{ vertical: "a-vert", range: "^1.0.0" }]));
  assert.throws(() => r2.resolveOrder(), (e: unknown) => e instanceof RegistryError && e.code === "MISSING_DEPENDENCY");
  r2.register(mk("a-vert", [], "2.0.0"));
  assert.throws(() => r2.resolveOrder(), (e: unknown) => e instanceof RegistryError && e.code === "DEPENDENCY_VERSION");

  const r3 = new VerticalRegistry();
  r3.register(mk("b-vert", [{ vertical: "a-vert", range: "^1.0.0" }])); r3.register(mk("a-vert"));
  assert.deepEqual(r3.resolveOrder(), ["a-vert", "b-vert"]);

  const r4 = new VerticalRegistry();
  r4.register(mk("a-vert", [{ vertical: "b-vert", range: "^1.0.0" }])); r4.register(mk("b-vert", [{ vertical: "a-vert", range: "^1.0.0" }]));
  assert.throws(() => r4.resolveOrder(), (e: unknown) => e instanceof RegistryError && e.code === "DEPENDENCY_CYCLE");

  const r5 = new VerticalRegistry();
  const x = mk("x-vert"); x.events = [{ name: "SharedEvent", version: "1.0.0", description: "" }];
  const y = mk("y-vert"); y.events = [{ name: "SharedEvent", version: "1.0.0", description: "" }];
  r5.register(x); r5.register(y);
  assert.equal(r5.crossCheck()[0]?.code, "EVENT_COLLISION");
});

test("registry stores a copy: later mutation of the input cannot change the registered manifest", () => {
  const reg = new VerticalRegistry(); const m = buildRef(); reg.register(m);
  m.status = "GA";
  assert.equal(reg.get(m.id)!.status, "BUILD");
});

test("four operating combinations: Kiorly outage never removes internal capabilities", () => {
  const m = buildRef();
  for (const structure of ["INDEPENDENT_ORGANIZATION", "INTEGRATED_DEPARTMENT"] as const) {
    const up = resolveOperatingMode(m, ctx(m, { structure, kiorly: "CONNECTED" }));
    const down = resolveOperatingMode(m, ctx(m, { structure, kiorly: "CONNECTED", kiorlyReachable: false }));
    const off = resolveOperatingMode(m, ctx(m, { structure, kiorly: "DISCONNECTED" }));
    assert.ok(up.marketplaceActive); assert.ok(!down.marketplaceActive); assert.ok(!off.marketplaceActive);
    const internal = (r: typeof up) => r.effectiveCapabilities.filter((c) => c !== "marketplace-publishing").sort();
    assert.deepEqual(internal(down), internal(up)); assert.deepEqual(internal(off), internal(up));
    assert.equal(up.hardKiorlyDependency, false);
  }
});

test("integrated department shares host organisation administration; independent owns its own", () => {
  const m = buildRef();
  const i = resolveOperatingMode(m, ctx(m, { structure: "INTEGRATED_DEPARTMENT" }));
  assert.equal(i.patientRegistry, "HOST_ORGANIZATION_SHARED"); assert.equal(i.billing, "HOST_CONSOLIDATABLE");
  const o = resolveOperatingMode(m, ctx(m, { structure: "INDEPENDENT_ORGANIZATION" }));
  assert.equal(o.patientRegistry, "OWN");
  const orphan = resolveOperatingMode(m, ctx(m, { structure: "INTEGRATED_DEPARTMENT", hostOrganizationVerticals: [] }));
  assert.ok(orphan.unavailableReasons.includes("NO_HOST_ORGANIZATION"));
});

test("marketplace: most restrictive level wins and in-flight policy is fixed", () => {
  const m = buildRef();
  for (const level of ["organization", "branch", "department", "service"] as const) {
    const d = marketplaceDecision(m, ctx(m, { marketplaceSwitches: { organization: true, branch: true, department: true, service: true, [level]: false } }));
    assert.equal(d.acceptNew, false); assert.ok(d.reasons.includes(`${level.toUpperCase()}_SWITCH_OFF`));
    assert.equal(d.inFlight.keepExistingAppointments, true);
    assert.equal(d.inFlight.keepUnsettledTransactions, true);
    assert.equal(d.inFlight.keepAuditRecords, true);
    assert.equal(d.inFlight.keepClinicalObligations, true);
  }
  assert.equal(marketplaceDecision(m, ctx(m, { enabledFlags: [`${m.id}.enabled`] })).acceptNew, false);
});

test("country, organisation type and entitlement gate availability", () => {
  const m = buildRef(); m.organizationTypes = ["INDEPENDENT_ORGANIZATION"];
  assert.ok(resolveOperatingMode(m, ctx(m, { country: "SA" })).unavailableReasons.includes("COUNTRY_NOT_SUPPORTED"));
  assert.ok(resolveOperatingMode(m, ctx(m, { structure: "INTEGRATED_DEPARTMENT" })).unavailableReasons.includes("ORGANIZATION_TYPE_NOT_SUPPORTED"));
  assert.ok(resolveOperatingMode(m, ctx(m, { grantedEntitlements: [] })).unavailableReasons.includes("NOT_ENTITLED"));
});

test("scaffold generator output validates and passes conformance; the CLI writes it and refuses to overwrite", () => {
  const files = renderVerticalScaffold({ id: "dental-demo", nameEn: "Dental Demo", nameAr: "أسنان", capabilities: ["patient-management", "staff-management", "organization-management", "audit-logging"] });
  assert.deepEqual(Object.keys(files).sort(), [
    "packages/dental-demo-domain/package.json", "packages/dental-demo-domain/src/index.ts",
    "packages/dental-demo-domain/src/manifest.ts", "packages/dental-demo-domain/test/conformance.test.ts"]);
  const dir = mkdtempSync(join(tmpdir(), "kvf-"));
  try {
    const script = new URL("../scripts/scaffold.ts", import.meta.url).pathname;
    execFileSync("node", [script, "dental-demo", "Dental Demo", "أسنان", "patient-management,audit-logging", dir]);
    assert.ok(readFileSync(join(dir, "packages/dental-demo-domain/src/manifest.ts"), "utf8").includes('status: "SCAFFOLD"'));
    assert.throws(() => execFileSync("node", [script, "dental-demo", "Dental Demo", "أسنان", "patient-management", dir], { stdio: "pipe" }));
    assert.throws(() => execFileSync("node", [script, "x-vert", "X", "س", "not-a-capability", dir], { stdio: "pipe" }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("capability catalogue covers the spec list", () => {
  for (const c of ["patient-management", "digital-referrals", "payments", "marketplace-publishing", "ai-integration", "audit-logging", "consent"]) assert.ok(CAPABILITY_IDS.includes(c as never));
});

// KVF 1.1 (ADR-074 addendum): flag bindings to the existing control-plane catalogue, base products, legacy event names.
test("KVF 1.1: flag bindings route the master and marketplace switches to catalogue keys", () => {
  const m = buildRef();
  m.featureFlags = m.featureFlags.map((f) => ({ ...f, key: f.key.replace(/\.enabled$/, ".module").replace(/\.marketplace$/, ".kiorly_bookings") }));
  assert.ok(validateManifest(m).some((i) => i.code === "MASTER_FLAG_UNDECLARED"), "unbound renamed master flag must be reported");
  m.flagBindings = { enabled: `${m.id}.module`, marketplace: `${m.id}.kiorly_bookings` };
  assert.deepEqual(validateManifest(m), []);
  assert.equal(runConformance(m).passed, true, runConformance(m).failures.join("; "));
  const r = resolveOperatingMode(m, ctx(m, { enabledFlags: [`${m.id}.module`] }));
  assert.equal(r.verticalAvailable, true);
  assert.equal(r.marketplaceActive, false, "marketplace needs its own bound flag");
  assert.equal(resolveOperatingMode(m, ctx(m)).marketplaceActive, true);
});

test("KVF 1.1: a base product without a master flag is allowed only when BETA or GA, and stays internal-only with flags off", () => {
  const m = buildRef(); m.flagBindings = { enabled: null };
  assert.ok(validateManifest(m).some((i) => i.code === "MASTER_FLAG_REQUIRED"));
  m.status = "BETA";
  assert.deepEqual(validateManifest(m), []);
  const res = runConformance(m); assert.equal(res.passed, true, res.failures.join("; "));
  const off = resolveOperatingMode(m, ctx(m, { enabledFlags: [] }));
  assert.equal(off.verticalAvailable, true); assert.equal(off.marketplaceActive, false);
  assert.equal(resolveOperatingMode(m, ctx(m, { grantedEntitlements: [] })).verticalAvailable, false, "entitlement still gates a base product");
});

test("KVF 1.1: UPPER_SNAKE event names are accepted only for live (BETA or GA) verticals", () => {
  const m = buildRef(); m.events = [{ name: "APPOINTMENT_CONFIRMED", version: "1.0.0", description: "legacy" }];
  assert.ok(validateManifest(m).some((i) => i.code === "EVENT_NAME"));
  m.status = "GA"; assert.ok(!validateManifest(m).some((i) => i.code === "EVENT_NAME"));
  m.events = [{ name: "lower_snake", version: "1.0.0", description: "bad" }];
  assert.ok(validateManifest(m).some((i) => i.code === "EVENT_NAME"));
});

test("callers on the previous contract (older field names) get the same decision", async () => {
  const { marketplaceDecision } = await import("../src/operating-mode.ts");
  const { PREVIOUS_CONNECTIVITY_FIELD, PREVIOUS_REACHABLE_FIELD } = await import("../src/contract-wire.ts");
  const m = (await import("../src/index.ts")) as Record<string, unknown>;
  assert.equal(typeof marketplaceDecision, "function");
  assert.ok(m);
  const ctx = { structure: "INDEPENDENT_ORGANIZATION", country: "EG", enabledFlags: [], grantedEntitlements: [], marketplaceSwitches: { organization: true, branch: true, department: true, service: true }, [PREVIOUS_CONNECTIVITY_FIELD]: "DISCONNECTED", [PREVIOUS_REACHABLE_FIELD]: false };
  const d = marketplaceDecision({ marketplace: { eligible: true }, status: "GA", id: "x" } as never, ctx as never);
  assert.ok(d.reasons.includes("KIORLY_DISCONNECTED"));
});
