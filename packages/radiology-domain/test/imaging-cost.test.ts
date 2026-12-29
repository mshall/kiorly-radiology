import test from "node:test";
import assert from "node:assert/strict";
import {
  DomainError, costBreakdown, parseCostRates, parseQuota, quotaStatus, parseLifecyclePolicy, planLifecycle, protectionOf, eligibleForDisposalReview,
  assertNoProtectedDeletion, storageCommitmentText, simulateBranch, detectCostSpikes, COST_CATEGORIES,
} from "../src/index.ts";
import type { PeriodUsage, ImagingCostRates, RetainedStudy, RetentionRule, LegalHold } from "../src/index.ts";

// G01 S09 imaging cost model. All figures are SYNTHETIC test inputs, not prices and not retention advice.
const GIB = 1024 ** 3;
const code = (e: unknown) => (e instanceof DomainError ? e.code : "NOT_DOMAIN_ERROR");
const RATES: ImagingCostRates = parseCostRates({
  managementPerStudyMinor: 100, reportingPerStudyMinor: 200, storagePerGibMonthMinor: { HOT: 5000, WARM: 2000, ARCHIVE: 500 },
  archiveRetrievalPerGibMinor: 300, egressPerGibMinor: 50, externalPacsPerStudyMinor: 700, externalPacsMonthlyFlatMinor: 1000,
});
const USAGE: PeriodUsage = {
  reportedStudies: 10,
  studies: [
    { studyId: "s1", branchId: "b1", bytes: GIB, tier: "HOT" }, { studyId: "s2", branchId: "b1", bytes: GIB, tier: "HOT" },
    { studyId: "s3", branchId: "b1", bytes: 2 * GIB, tier: "WARM" }, { studyId: "x1", branchId: "b1", bytes: GIB, tier: "HOT", external: true },
  ],
  retrievals: [{ studyId: "s9", bytes: GIB, outcome: "OK" }, { studyId: "s8", bytes: 5 * GIB, outcome: "FAILED" }],
  egressBytes: 2 * GIB,
};
const line = (b: ReturnType<typeof costBreakdown>, c: string) => b.lines.find((l) => l.category === c)!.valueMinor;

test("S09-R025/27/28/29/30 six costs are separate, hand-calculated, and a failed retrieval is not charged", () => {
  const b = costBreakdown(USAGE, RATES);
  assert.deepEqual(b.lines.map((l) => l.category), [...COST_CATEGORIES]);
  assert.equal(line(b, "MANAGEMENT"), 1000);
  assert.equal(line(b, "REPORTING"), 2000);
  assert.equal(line(b, "STORAGE"), 14000, "2 GiB hot x 5000 + 2 GiB warm x 2000; the external study is not in the own archive");
  assert.equal(line(b, "ARCHIVE_RETRIEVAL"), 300, "only the successful 1 GiB retrieval");
  assert.equal(line(b, "EGRESS"), 100);
  assert.equal(line(b, "EXTERNAL_PACS"), 1700);
  assert.equal(b.totalMinor, 19100);
  assert.equal(b.costPerStudyMinor, 1910);
});

test("S09-R039 a missing input is UNKNOWN, never zero, and no total or cost per study is invented", () => {
  const { managementPerStudyMinor: _m, ...noMgmt } = RATES;
  const b = costBreakdown(USAGE, noMgmt);
  assert.equal(line(b, "MANAGEMENT"), null);
  assert.equal(b.lines.find((l) => l.category === "MANAGEMENT")!.kind, "UNKNOWN");
  assert.equal(b.totalMinor, null);
  assert.equal(b.costPerStudyMinor, null);
  assert.equal(b.knownPartMinor, 18100);
  assert.equal(costBreakdown({ ...USAGE, reportedStudies: 0 }, RATES).costPerStudyMinor, null, "no reported study: no per-study figure");
});

test("rates are validated: negative, fractional and unknown inputs are refused", () => {
  assert.equal(code((() => { try { parseCostRates({ egressPerGibMinor: -1 }); } catch (e) { return e; } })()), "COST_RATES");
  assert.equal(code((() => { try { parseCostRates({ egressPerGibMinor: 1.5 }); } catch (e) { return e; } })()), "COST_RATES");
  assert.equal(code((() => { try { parseCostRates({ freeStorage: 0 }); } catch (e) { return e; } })()), "COST_RATES");
  assert.equal(code((() => { try { parseCostRates({ storagePerGibMonthMinor: { COLD: 1 } }); } catch (e) { return e; } })()), "COST_RATES");
});

const rules: RetentionRule[] = [{ id: "r-synthetic", retainDays: 100, approvedBy: "counsel-synthetic" }];
const study = (over: Partial<RetainedStudy> = {}): RetainedStudy => ({ studyId: "a", subjectRef: "p1", acquiredOn: "2027-01-01", tier: "HOT", retentionRuleId: "r-synthetic", ...over });
const TODAY = "2027-06-01";

test("S09-R033 retention: no approved rule means protected, a running period means protected, an elapsed one reaches review only", () => {
  assert.equal(protectionOf(study({ retentionRuleId: undefined }), rules, [], TODAY), "NO_APPROVED_RETENTION_RULE");
  assert.equal(protectionOf(study(), [{ id: "r-synthetic", retainDays: 100, approvedBy: " " }], [], TODAY), "NO_APPROVED_RETENTION_RULE", "an unapproved rule does not count");
  assert.equal(protectionOf(study({ acquiredOn: "2027-05-01" }), rules, [], TODAY), "RETENTION_RUNNING");
  assert.equal(protectionOf(study(), rules, [], TODAY), "RETENTION_ELAPSED_REVIEW_ONLY");
  assert.equal(eligibleForDisposalReview(study(), rules, [], TODAY), true);
});

test("S09-R033 a legal hold wins over an elapsed retention period, by study or by patient, until released", () => {
  const hold: LegalHold = { subjectRef: "p1", placedAt: "2027-02-01" };
  assert.equal(protectionOf(study(), rules, [hold], TODAY), "LEGAL_HOLD");
  assert.equal(eligibleForDisposalReview(study(), rules, [hold], TODAY), false);
  assert.equal(protectionOf(study({ subjectRef: "p2" }), rules, [{ studyId: "a", placedAt: "2027-02-01" }], TODAY), "LEGAL_HOLD");
  assert.equal(protectionOf(study(), rules, [{ ...hold, releasedAt: "2027-03-01" }], TODAY), "RETENTION_ELAPSED_REVIEW_ONLY");
});

test("S09-R032 lifecycle tiers only move data to colder tiers, need configured ages, and skip legal holds", () => {
  assert.equal(code((() => { try { parseLifecyclePolicy({}); } catch (e) { return e; } })()), "LIFECYCLE_POLICY");
  assert.equal(code((() => { try { parseLifecyclePolicy({ warmAfterDays: 30, archiveAfterDays: 30 }); } catch (e) { return e; } })()), "LIFECYCLE_POLICY");
  const policy = parseLifecyclePolicy({ warmAfterDays: 30, archiveAfterDays: 90 });
  const studies = [study({ studyId: "new", acquiredOn: "2027-05-25" }), study({ studyId: "mid", acquiredOn: "2027-04-15" }), study({ studyId: "old", acquiredOn: "2027-01-01" }), study({ studyId: "held", subjectRef: "ph", acquiredOn: "2026-01-01" }), study({ studyId: "already", acquiredOn: "2027-01-01", tier: "ARCHIVE" })];
  const moves = planLifecycle(studies, policy, [{ subjectRef: "ph", placedAt: "2027-01-01" }], TODAY);
  assert.deepEqual(moves, [{ studyId: "mid", from: "HOT", to: "WARM" }, { studyId: "old", from: "HOT", to: "ARCHIVE" }]);
  assert.ok(moves.every((m) => ["WARM", "ARCHIVE"].includes(m.to)), "no move can be a deletion");
});

test("S09-R037 quotas are finite and report OK, ALERT, EXCEEDED with an action that never deletes", () => {
  const q = parseQuota({ quotaBytes: 100 * GIB, alertAtBps: 8000 });
  assert.equal(quotaStatus(10 * GIB, q).state, "OK");
  const alert = quotaStatus(85 * GIB, q);
  assert.deepEqual([alert.state, alert.usedBps, alert.action], ["ALERT", 8500, "REVIEW_TIERING_OR_EXPAND_QUOTA"]);
  const over = quotaStatus(101 * GIB, q);
  assert.deepEqual([over.state, over.remainingBytes], ["EXCEEDED", 0]);
});

test("S09-R044 an unlimited quota cannot be configured or promised", () => {
  for (const bad of [Infinity, null, undefined, "unlimited", 0, -1, Number.MAX_VALUE, 1.5]) assert.equal(code((() => { try { parseQuota({ quotaBytes: bad, alertAtBps: 8000 }); } catch (e) { return e; } })()), "QUOTA_NOT_FINITE", String(bad));
  assert.equal(code((() => { try { parseQuota(null); } catch (e) { return e; } })()), "QUOTA");
  const text = storageCommitmentText(parseQuota({ quotaBytes: 100 * GIB, alertAtBps: 8000 }));
  assert.match(text, /Up to 100 GiB/);
  assert.doesNotMatch(text, /unlimited|unbounded|no limit/i);
});

test("S09-R040 a cost saving can never delete protected data; only an elapsed, approved, hold-free study may be proposed for review", () => {
  const studies = [study({ studyId: "ok" }), study({ studyId: "running", acquiredOn: "2027-05-01" }), study({ studyId: "norule", retentionRuleId: undefined }), study({ studyId: "held", subjectRef: "ph" })];
  const holds: LegalHold[] = [{ subjectRef: "ph", placedAt: "2027-01-01" }];
  assert.doesNotThrow(() => assertNoProtectedDeletion([{ kind: "DELETE", studyId: "ok" }, { kind: "TIER_MOVE", studyId: "held", to: "ARCHIVE" }], studies, rules, holds, TODAY));
  for (const id of ["running", "norule", "held", "unknown-study"]) assert.equal(code((() => { try { assertNoProtectedDeletion([{ kind: "DELETE", studyId: id }], studies, rules, holds, TODAY); } catch (e) { return e; } })()), "PROTECTED_DATA_NOT_DELETABLE_FOR_COST", id);
});

test("S09-R041 one high-volume branch: a hand-calculated projection that is labelled ESTIMATED and reports quota pressure", () => {
  const r = simulateBranch({ studiesPerDay: 100, avgStudyBytes: 512 * 1024 ** 2, days: 30, tier: "HOT", egressShareBps: 1000, retrievalsPerDay: 2 }, RATES, parseQuota({ quotaBytes: 1000 * GIB, alertAtBps: 8000 }));
  assert.equal(r.kind, "ESTIMATED");
  assert.equal(r.studies, 3000);
  assert.equal(r.usedBytes, 3000 * 512 * 1024 ** 2, "1500 GiB");
  assert.equal(r.quota.state, "EXCEEDED");
  assert.equal(line(r.cost, "STORAGE"), 1500 * 5000);
  assert.equal(line(r.cost, "ARCHIVE_RETRIEVAL"), Math.ceil((60 * 512 * 1024 ** 2 * 300) / GIB), "60 retrievals of half a GiB");
  assert.equal(line(r.cost, "EGRESS"), 150 * 50, "10% of 1500 GiB at 50");
});

test("S09-R042 cost spikes: rises over the configured threshold are flagged per category; unknown categories are listed, not hidden", () => {
  const base = costBreakdown(USAGE, RATES);
  const spiked = costBreakdown({ ...USAGE, egressBytes: 20 * GIB, retrievals: [...USAGE.retrievals, { studyId: "s7", bytes: GIB, outcome: "OK" }] }, RATES);
  const r = detectCostSpikes(base, spiked, 5000);
  assert.deepEqual(r.spikes.map((s) => s.category).sort(), ["ARCHIVE_RETRIEVAL", "EGRESS"]);
  assert.equal(r.spikes.find((s) => s.category === "EGRESS")!.risePct, 900);
  assert.equal(r.unknown.length, 0);
  assert.deepEqual(detectCostSpikes(base, base, 5000).spikes, []);
  const { reportingPerStudyMinor: _r, ...noReporting } = RATES;
  assert.deepEqual(detectCostSpikes(base, costBreakdown(USAGE, noReporting), 5000).unknown, ["REPORTING"]);
  assert.equal(code((() => { try { detectCostSpikes(base, base, 0); } catch (e) { return e; } })()), "SPIKE_THRESHOLD");
});
