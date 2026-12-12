import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canRequest, computeRadiologySteps, progressPct } from "../src/kiorly-connect.logic.ts";
import { connectKek, sealForTest, unseal } from "../src/kiorly-connect.ts";

describe("radiology kiorly-connect steps (Mode B)", () => {
  it("blocks request until licences, catalogue, payout and terms are done", () => {
    const steps = computeRadiologySteps({
      status: "CONSENTED",
      branches: 1,
      services: 2,
      pricedServices: 2,
      branchesMissingLicence: 0,
      branchesMissingRadiationLicence: 1,
      termsAccepted: true,
      payoutLabel: true,
      liveOnKiorly: false,
    });
    assert.equal(steps.find((s) => s.key === "licence")?.status, "action_needed");
    assert.equal(canRequest(steps, "CONSENTED"), false);
  });

  it("allows request when every required step is done", () => {
    const steps = computeRadiologySteps({
      status: "CONSENTED",
      branches: 1,
      services: 1,
      pricedServices: 1,
      branchesMissingLicence: 0,
      branchesMissingRadiationLicence: 0,
      termsAccepted: true,
      payoutLabel: true,
      liveOnKiorly: false,
    });
    assert.equal(canRequest(steps, "CONSENTED"), true);
    assert.ok(progressPct(steps) >= 70);
    assert.equal(steps.find((s) => s.key === "request")?.status, "action_needed");
  });
});

describe("Kiorly Connect key fails closed in production", () => {
  it("production without INTEGRATION_KEK, with a short one or with the development key: SECRETS_NOT_CONFIGURED; development keeps its fallback", () => {
    for (const k of [undefined, "short", "dev-kek-change-me-dev-kek-change-me!"]) assert.throws(() => connectKek({ RM_MODE: "production", ...(k ? { INTEGRATION_KEK: k } : {}) }), (e: { code?: string }) => e.code === "SECRETS_NOT_CONFIGURED");
    assert.equal(connectKek({ RM_MODE: "production", INTEGRATION_KEK: "k".repeat(32) }), "k".repeat(32));
    assert.equal(connectKek({ RM_MODE: "simulated" }), "dev-kek-change-me-dev-kek-change-me!");
  });
});

describe("Kiorly Connect intake key is encrypted at rest", () => {
  it("v2 seal does not contain the value, opens with the key, and fails on tampering", () => {
    const secret = "intake-key-SYNTHETIC-0123456789";
    const enc = sealForTest(secret);
    assert.match(enc, /^v2\./); assert.ok(!enc.includes(Buffer.from(secret).toString("base64url")), "not readable without the key");
    assert.equal(unseal(enc), secret);
    const parts = enc.split("."); parts[2] = Buffer.from("x" + Buffer.from(parts[2]!, "base64url").toString("latin1"), "latin1").toString("base64url");
    assert.equal(unseal(parts.join(".")), undefined);
  });
});
