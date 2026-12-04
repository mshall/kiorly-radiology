import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canRequest, computeRadiologySteps, progressPct } from "../src/kiorex-connect.logic.ts";

describe("radiology kiorex-connect steps (Mode B)", () => {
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
      liveOnKiorex: false,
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
      liveOnKiorex: false,
    });
    assert.equal(canRequest(steps, "CONSENTED"), true);
    assert.ok(progressPct(steps) >= 70);
    assert.equal(steps.find((s) => s.key === "request")?.status, "action_needed");
  });
});
