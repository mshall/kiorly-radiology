// R05 contrast safety: the software only stops, never clears; thresholds come from the centre's radiologist; missing, stale or low eGFR, allergy, unknown allergy and prior reaction stop.
import test from "node:test";
import assert from "node:assert/strict";
import { contrastSafety, checkContrastPolicy } from "../src/index.ts";
import type { ContrastPolicy } from "../src/index.ts";

const NOW = "2027-03-01T08:00:00.000Z";
const policy: ContrastPolicy = { egfrStopBelow: 30, egfrReviewBelow: 45, egfrMaxAgeDays: 90, approvedBy: "rad-lead", approvedAt: "2027-01-01T00:00:00.000Z" };
const egfr = (value: number, measuredAt = "2027-02-15T00:00:00.000Z") => ({ value, measuredAt });

test("no contrast planned: nothing to check", () => assert.equal(contrastSafety({ planned: false, allergy: "UNKNOWN" }, null, NOW).status, "NOT_PLANNED"));
test("no approved policy stops every contrast exam (fail safe)", () => assert.deepEqual(contrastSafety({ planned: true, egfr: egfr(90), allergy: "NO" }, null, NOW).stops, ["THRESHOLDS_NOT_APPROVED"]));
test("renal function: missing, outdated, below stop, below review each stop; normal finds no stop; never auto-cleared", () => {
  const s = (f: object) => contrastSafety({ planned: true, allergy: "NO", ...f }, policy, NOW);
  assert.deepEqual(s({}).stops, ["EGFR_MISSING"]);
  assert.deepEqual(s({ egfr: egfr(90, "2026-10-01T00:00:00.000Z") }).stops, ["EGFR_OUTDATED"]);
  assert.deepEqual(s({ egfr: egfr(25) }).stops, ["EGFR_BELOW_STOP"]);
  assert.deepEqual(s({ egfr: egfr(40) }).stops, ["EGFR_BELOW_REVIEW"]);
  assert.deepEqual(s({ egfr: egfr(30) }).stops, ["EGFR_BELOW_REVIEW"], "the stop line itself is still under review"); const ok = s({ egfr: egfr(60) }); assert.equal(ok.status, "NO_STOP"); assert.equal(ok.egfrAgeDays, 14); assert.equal(ok.autoCleared, false);
  assert.equal(s({ egfr: egfr(45) }).status, "NO_STOP");
  assert.throws(() => s({ egfr: egfr(90, "2027-04-01T00:00:00.000Z") }), /in the past/);
  assert.throws(() => s({ egfr: egfr(-1) }), /between 0 and 250/);
});
test("allergy: YES and UNKNOWN stop; a previous reaction stops; premedication is recorded with drug, dose, time and who", () => {
  assert.deepEqual(contrastSafety({ planned: true, egfr: egfr(90), allergy: "YES" }, policy, NOW).stops, ["CONTRAST_ALLERGY"]);
  assert.deepEqual(contrastSafety({ planned: true, egfr: egfr(90), allergy: "UNKNOWN" }, policy, NOW).stops, ["ALLERGY_UNKNOWN"]);
  assert.deepEqual(contrastSafety({ planned: true, egfr: egfr(90), allergy: "NO", priorReaction: "YES" }, policy, NOW).stops, ["PRIOR_REACTION"]);
  assert.throws(() => contrastSafety({ planned: true, egfr: egfr(90), allergy: "YES", premedication: [{ drug: "prednisolone", dose: "", givenAt: NOW, by: "n1" }] }, policy, NOW), /premedication/);
});
test("the policy itself is checked: ordered thresholds, age bounds, a named approver", () => {
  checkContrastPolicy(policy);
  assert.throws(() => checkContrastPolicy({ ...policy, egfrStopBelow: 50 }), /stop <= review/);
  assert.throws(() => checkContrastPolicy({ ...policy, egfrMaxAgeDays: 0 }), /1 to 365/);
  assert.throws(() => checkContrastPolicy({ ...policy, approvedBy: "" }), /approves/);
});
