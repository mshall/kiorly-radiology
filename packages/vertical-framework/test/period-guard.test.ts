import test from "node:test";
import assert from "node:assert/strict";
import { postLedger, postMirror, PeriodPostingRefusedError } from "../src/index.ts";
import type { SqlClient, PeriodGuardPort } from "../src/index.ts";

const fake = (rowCount = 1) => {
  const calls: string[] = [];
  const c: SqlClient = { async query(sql: string) { calls.push(sql); return { rows: rowCount > 0 && /select \* from ledger_entries/i.test(sql) ? [{ credit_account: "b", debit_account: "a", amount_minor: 5, currency: "EGP", source_type: "S", source_id: "1" }] : [], rowCount }; } };
  return { c, calls };
};
const posting = { postingKey: "k1", kind: "sale", debit: "cash", credit: "revenue", amountMinor: 100, currency: "EGP", sourceType: "invoice", sourceId: "i1" };

test("postLedger without a guard is unchanged", async () => {
  const { c, calls } = fake();
  assert.equal(await postLedger(c, "org", posting), true);
  assert.equal(calls.length, 1);
});
test("postLedger calls the guard and refuses with the engine code before any insert", async () => {
  const { c, calls } = fake();
  const seen: unknown[] = [];
  const guard: PeriodGuardPort = { async assertPostingAllowed(i) { seen.push(i); return { allowed: false, code: "POSTING_PERIOD_CLOSED" }; } };
  await assert.rejects(() => postLedger(c, "org", posting, guard), (e: unknown) => e instanceof PeriodPostingRefusedError && e.code === "POSTING_PERIOD_CLOSED");
  assert.equal(calls.length, 0);
  assert.equal((seen[0] as any).orgId, "org");
  assert.equal((seen[0] as any).postingKey, "k1");
});
test("postLedger proceeds when the guard allows", async () => {
  const { c, calls } = fake();
  const guard: PeriodGuardPort = { assertPostingAllowed: () => ({ allowed: true }) };
  assert.equal(await postLedger(c, "org", posting, guard), true);
  assert.equal(calls.length, 1);
});
test("postMirror passes the guard to postLedger", async () => {
  const { c, calls } = fake();
  let called = 0;
  const guard: PeriodGuardPort = { assertPostingAllowed() { called++; return { allowed: true }; } };
  await postMirror(c, "org", "k1", { postingKey: "k2", kind: "mirror" }, guard);
  assert.equal(called, 1);
  assert.equal(calls.length, 2);
});
