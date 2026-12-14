import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assembleRadiologyBillingReadSnapshot } from "./billing-projection.core.ts";

describe("CLOSE-017 radiology billing-projection.core", () => {
  it("paid subscription with plan price is contracted_authoritative", () => {
    const snap = assembleRadiologyBillingReadSnapshot({
      market: "EG",
      facts: [{
        orgId: "org1", externalOrgId: null, subscriptionId: "org1", status: "ACTIVE", interval: "MONTHLY",
        edition: "RADIOLOGY_PRO", marketCode: "EG", currentPeriodStart: null, currentPeriodEnd: "2027-01-01T00:00:00.000Z",
        autoRenew: true, downgradedToLiteAt: null, planPriceAmount: "1499.00", planPriceCurrency: "EGP", planPriceVersion: 1, invoiceRefs: [],
      }],
    });
    assert.equal(snap.subscriptions[0]?.revenueKind, "contracted_authoritative");
    assert.equal(snap.subscriptions[0]?.contractedRecurringMinor, 149_900);
  });
});