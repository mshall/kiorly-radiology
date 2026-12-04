import test from "node:test";
import assert from "node:assert/strict";
import { rankPriors, checkStructured, checkFollowupRules, followupFor } from "../src/index.ts";

test("R01 ranking: same procedure, then same modality, then body part; newest first; window and future excluded; other relevance only on request", () => {
  const cur = { examId: "x", modality: "CT" as const, procedureCode: "CT-CHEST", bodyPart: "CHEST", performedAt: "2027-03-01T00:00:00.000Z" };
  const c = (examId: string, modality: any, procedureCode: string, performedAt: string, bodyPart = "") => ({ examId, modality, procedureCode, bodyPart, performedAt, hasReport: true });
  const list = [c("old-proc", "CT", "CT-CHEST", "2024-01-01T00:00:00.000Z"), c("new-proc", "CT", "ct-chest", "2026-01-01T00:00:00.000Z"), c("same-mod", "CT", "CT-HEAD", "2026-06-01T00:00:00.000Z"),
    c("xray-chest", "XRAY", "XR-CHEST", "2026-07-01T00:00:00.000Z", "chest"), c("us", "US", "US-ABD", "2026-08-01T00:00:00.000Z"), c("future", "CT", "CT-CHEST", "2027-04-01T00:00:00.000Z"), c("ancient", "CT", "CT-CHEST", "2010-01-01T00:00:00.000Z")];
  assert.deepEqual(rankPriors(cur, list).map((x) => x.examId), ["new-proc", "old-proc", "same-mod", "xray-chest"]);
  assert.deepEqual(rankPriors(cur, list, { includeOther: true }).map((x) => x.examId).at(-1), "us");
  assert.equal(rankPriors(cur, list, { limit: 1 }).length, 1);
});
test("R02 codes and centre rules: scheme by modality, categories, laterality where it applies; rules need an approver; NONE and missing rules create nothing", () => {
  assert.deepEqual(checkStructured({ scheme: "BIRADS", category: "4B", laterality: "LEFT" }, "MAMMO"), { scheme: "BIRADS", category: "4B", laterality: "LEFT" });
  assert.throws(() => checkStructured({ scheme: "TIRADS", category: "TR3" }, "CT"), /not used for CT/);
  const rules = [{ scheme: "BIRADS" as const, category: "3", action: "SHORT_INTERVAL_FOLLOW_UP" as const, intervalMonths: 6, approvedBy: "lead", approvedAt: "2027-01-01T00:00:00.000Z" }, { scheme: "BIRADS" as const, category: "1", action: "NONE" as const, approvedBy: "lead", approvedAt: "2027-01-01T00:00:00.000Z" }];
  checkFollowupRules(rules);
  assert.throws(() => checkFollowupRules([...rules, rules[0]!]), /two rules/);
  assert.equal(followupFor({ scheme: "BIRADS", category: "3" }, rules, "2027-01-31T10:00:00.000Z")!.dueOn, "2027-07-31");
  assert.equal(followupFor({ scheme: "BIRADS", category: "1" }, rules, "2027-01-31T10:00:00.000Z"), null);
  assert.equal(followupFor({ scheme: "BIRADS", category: "4A" }, rules, "2027-01-31T10:00:00.000Z"), null);
});
