import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCutover, parseThresholds } from "../src/fi-settings.ts";

test("thresholds: whole basis points in range; null returns to the default", () => {
  assert.deepEqual(parseThresholds({ supplierRiseBps: 1500, underusedBelowBps: null }), { supplierRiseBps: 1500 });
  for (const bad of [null, [], { x: 1 }, { supplierRiseBps: -1 }, { underusedBelowBps: 10_001 }, { supplierRiseBps: 1.5 }]) assert.throws(() => parseThresholds(bad), RangeError);
});

test("cut-over: only a month that has not started, and never changed once it has", () => {
  assert.equal(checkCutover(null, "2027-03-01", "2027-02-10"), "2027-03-01");
  assert.equal(checkCutover("2027-03-01", null, "2027-02-10"), null);
  assert.throws(() => checkCutover(null, "2027-02-01", "2027-02-10"), /not started/);
  assert.throws(() => checkCutover(null, "2027-03-02", "2027-02-10"), /first day/);
  assert.throws(() => checkCutover("2027-02-01", "2027-03-01", "2027-02-10"), /cannot be changed/);
});
