import { OPERATING_MODE_MARKETPLACE, OPERATING_MODE_STANDALONE } from "../src/contract-wire.ts";
// OB-06 / OB-29: Kiorly Connect's provider policy advice comes from the shared engines helper (providerOnboarding.adviceFor, engines 0.14.0), with no
// local copy of the mapping. Advice is display only: it always says a production verification and a human decision are required.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { providerOnboarding } from "@kiorly/engines";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "kxc" }); });
after(async () => { await w?.close(); });

test("Connect view: provider policy advice is the engine's adviceFor for RADIOLOGY in the centre's market (standalone until requested)", async () => {
  const v = await w.app.kiorlyConnectGet(who.admin(S.orgId)) as { providerPolicy: providerOnboarding.ProviderPolicyAdvice | null };
  const expected = providerOnboarding.adviceFor({ verticals: ["RADIOLOGY"], market: "EG", organizationType: "SINGLE_BRANCH", operatingMode: OPERATING_MODE_STANDALONE, status: "CONFIGURATION_IN_PROGRESS",
    verification: { verificationMode: "FIXTURE", agreementsSigned: false, subscriptionReady: true, payReady: false, workspaceProvisioned: true, marketplaceEligible: false } });
  assert.ok(v.providerPolicy);
  assert.equal(v.providerPolicy.policyVersion, expected.policyVersion); assert.equal(v.providerPolicy.countryCode, "EG");
  assert.deepEqual(v.providerPolicy.verticals, ["RADIOLOGY"]); assert.equal(v.providerPolicy.operatingMode, OPERATING_MODE_STANDALONE);
  assert.deepEqual(v.providerPolicy.credentials, expected.credentials); assert.deepEqual(v.providerPolicy.documents, expected.documents);
  assert.equal(v.providerPolicy.productionVerificationRequired, true); assert.equal(v.providerPolicy.decisionRequired, true, "advice never activates anything");
  await rejectsCode(w.app.kiorlyConnectGet(who.reception(S.orgId)), "FORBIDDEN");
});

test("an unknown market fails closed in the engine; the view then shows no advice instead of a wrong one", async () => {
  assert.throws(() => providerOnboarding.adviceFor({ verticals: ["RADIOLOGY"], market: "ZZ" }), (e: { code?: string }) => e.code === "UNKNOWN_MARKET");
  await w.db.system((c) => c.query("update organizations set country='ZZ' where id=$1", [S.orgId]));
  try { const v = await w.app.kiorlyConnectGet(who.admin(S.orgId)) as { providerPolicy: unknown }; assert.equal(v.providerPolicy, null); }
  finally { await w.db.system((c) => c.query("update organizations set country='EG' where id=$1", [S.orgId])); }
});

/** The deleted local mapping, kept here only as the parity reference (test file, not product code). */
function legacyRadiologyPolicy(marketplaceIntent: boolean, termsAccepted: boolean) {
  const pack = providerOnboarding.EGYPT_POLICY_PACK_V1;
  const operatingMode: providerOnboarding.OperatingMode = marketplaceIntent ? OPERATING_MODE_MARKETPLACE : OPERATING_MODE_STANDALONE;
  const organizationType: providerOnboarding.OrganizationType = "SINGLE_BRANCH";
  const req = providerOnboarding.requirementsFor(pack, { verticals: ["RADIOLOGY"], organizationType, operatingMode });
  const draft = providerOnboarding.seedRequiredTasks({ applicationId: "radiology-connect", countryCode: "EG", verticals: ["RADIOLOGY"], organizationType, operatingMode, status: "CONFIGURATION_IN_PROGRESS", verificationMode: "FIXTURE",
    tasks: {}, riskSignals: [], agreementsSigned: termsAccepted, subscriptionReady: true, payReady: false, workspaceProvisioned: true, marketplaceEligible: marketplaceIntent, policyVersion: pack.version }, pack);
  const risk = providerOnboarding.assessRisk(draft, pack);
  return { countryCode: pack.countryCode, operatingMode, organizationType, documents: req.documents.map((d) => ({ key: d.key, kind: d.kind, required: d.required })),
    credentials: req.credentials.map((c) => ({ key: c.key, kind: c.kind, required: c.required, ...(c.registry ? { registry: c.registry } : {}) })),
    activationGates: providerOnboarding.activationGates(draft, risk), risk, straightThroughEligible: providerOnboarding.straightThroughEligible(draft, pack) };
}

test("PARITY: adviceFor gives the same documents, credentials, risk, gates and straight-through answer as the deleted local mapping (Egypt, standalone and marketplace, terms on and off)", () => {
  for (const marketplaceIntent of [false, true]) for (const termsAccepted of [false, true]) {
    const old = legacyRadiologyPolicy(marketplaceIntent, termsAccepted);
    const now = providerOnboarding.adviceFor({ verticals: ["RADIOLOGY"], market: "EG", organizationType: "SINGLE_BRANCH", operatingMode: old.operatingMode, status: "CONFIGURATION_IN_PROGRESS",
      verification: { verificationMode: "FIXTURE", agreementsSigned: termsAccepted, subscriptionReady: true, payReady: false, workspaceProvisioned: true, marketplaceEligible: marketplaceIntent } });
    const tag = `${old.operatingMode}, terms ${termsAccepted}`;
    assert.equal(now.countryCode, old.countryCode, tag); assert.equal(now.operatingMode, old.operatingMode, tag); assert.equal(now.organizationType, old.organizationType, tag);
    // the same set; the engine lists them sorted by key (order is presentation only)
    const byKey = <T extends { key: string }>(a: T[]) => [...a].sort((x, y) => x.key.localeCompare(y.key));
    assert.deepEqual(byKey(now.documents), byKey(old.documents), `${tag}: documents`); assert.deepEqual(byKey(now.credentials), byKey(old.credentials), `${tag}: credentials`);
    assert.deepEqual(now.risk, old.risk, `${tag}: risk`); assert.deepEqual(now.activationGates, old.activationGates, `${tag}: gates`);
    assert.equal(now.straightThroughEligible, old.straightThroughEligible, `${tag}: straight-through`);
  }
});
