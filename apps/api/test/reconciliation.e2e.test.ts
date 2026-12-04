// E32 reconciliation money invariants on engines reconcile: BALANCED (every match pairs equal amounts in one currency; matched ledger total = matched lines
// total), IDEMPOTENT (re-import and re-run change nothing), CONCURRENT (parallel runs match each posting and each line at most once); settlement maker-checker
// and release blocked by open exceptions. Ledger side = the same postings the Kiorly Pay callback writes (captures debit PSP, refunds credit PSP).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { postLedger } from "@kiorly/vertical-framework";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
const fin = (id = "fin-1") => ({ ...who.admin(S.orgId), userId: id, permissions: ["radiology.finance.view", "radiology.admin"] });
const capture = (intent: string, n: number, amount: number) => w.db.tenant(S.orgId, (c) => postLedger(c, S.orgId, { postingKey: `online:${intent}:captured:${n}`, kind: "PAYMENT", debit: "PSP:STANDALONE", credit: "PATIENT_DEPOSITS", amountMinor: amount, currency: "EGP", sourceType: "booking", sourceId: `bk-${intent}` }));
const refund = (rf: string, amount: number) => w.db.tenant(S.orgId, (c) => postLedger(c, S.orgId, { postingKey: `online-refund:${rf}`, kind: "REFUND", debit: "PATIENT_DEPOSITS", credit: "PSP:STANDALONE", amountMinor: amount, currency: "EGP", sourceType: "booking", sourceId: "bk-x" }));
const counts = async () => (await w.db.system((c) => c.query("select count(*)::int n, count(distinct posting_key)::int p, count(distinct line_id)::int l from recon_matches where org_id=$1", [S.orgId]))).rows[0];
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "rec" }); });
after(async () => { await w?.close(); });
const today = () => new Date().toISOString().slice(0, 10);

test("BALANCED and IDEMPOTENT: captures and refunds matched by reference or amount and date, equal amounts only; re-import and re-run change nothing", async () => {
  await capture("pi_1", 10000, 10000); await capture("pi_2", 5000, 5000); await refund("rf_1", 2000);
  const lines = [{ externalId: "L1", amountMinor: 10000, currency: "EGP", reference: "pi_1", valueDate: today() }, { externalId: "L2", amountMinor: 5000, currency: "EGP", reference: "PAYOUT-77", valueDate: today() },
    { externalId: "L3", amountMinor: -2000, currency: "EGP", reference: "rf_1", valueDate: today() }, { externalId: "L4", amountMinor: 999, currency: "EGP", reference: "unknown", valueDate: today() }];
  await rejectsCode(w.app.importStatementLines(fin(), { source: "BANK", lines: [{ ...lines[0], amountMinor: 0 }] }), "INVALID_INPUT");
  assert.deepEqual(await w.app.importStatementLines(fin(), { source: "KIORLY_PAY_PAYOUT", lines }), { received: 4, inserted: 4, duplicates: 0 });
  const r = await w.app.reconcileRun(fin(), { from: today(), to: today() }); assert.equal(r.matched, 3); assert.equal(r.unmatchedLines, 1);
  const sums = (await w.db.system((c) => c.query(`select sum(case when l.debit_account like 'PSP:%' then l.amount_minor else -l.amount_minor end)::bigint ledger, sum(s.amount_minor)::bigint lines
    from recon_matches m join ledger_entries l on l.org_id=m.org_id and l.posting_key=m.posting_key join statement_lines s on s.org_id=m.org_id and s.id=m.line_id where m.org_id=$1`, [S.orgId]))).rows[0];
  assert.equal(Number(sums.ledger), Number(sums.lines), "balanced: matched ledger total equals matched lines total"); assert.equal(Number(sums.ledger), 13000);
  assert.deepEqual(await w.app.importStatementLines(fin(), { source: "KIORLY_PAY_PAYOUT", lines }), { received: 4, inserted: 0, duplicates: 4 }, "idempotent import");
  assert.equal((await w.app.reconcileRun(fin(), { from: today(), to: today() })).matched, 0, "idempotent run"); assert.equal((await counts()).n, 3);
  const st = await w.app.reconciliationStatus(fin(), { from: today(), to: today() }); assert.deepEqual(st.exceptions.lines.map((x: any) => x.amountMinor), [999]); assert.equal(st.exceptions.ledger.length, 0);
});

test("CONCURRENT: three parallel runs match each posting and each line exactly once", async () => {
  for (let i = 0; i < 20; i++) await capture(`pc_${i}`, 1, 100 + i);
  await w.app.importStatementLines(fin(), { source: "BANK", lines: Array.from({ length: 20 }, (_, i) => ({ externalId: `C${i}`, amountMinor: 100 + i, currency: "EGP", reference: `pc_${i}`, valueDate: today() })) });
  const runs = await Promise.all([1, 2, 3].map(() => w.app.reconcileRun(fin(), { from: today(), to: today() })));
  assert.equal(runs.reduce((s, r) => s + r.matched, 0), 20, "20 matches in total across the parallel runs");
  const c = await counts(); assert.equal(c.n, 23); assert.equal(c.p, 23); assert.equal(c.l, 23);
});

test("settlement: a second person approves; release is blocked while exceptions are open, allowed for a clean period", async () => {
  const s = await w.app.prepareSettlement(fin("fin-1"), { from: today(), to: today() }); assert.equal(s.amountMinor, 13000 + 20 * 100 + 190);
  await rejectsCode(w.app.prepareSettlement(fin("fin-1"), { from: today(), to: today() }), "DUPLICATE");
  await rejectsCode(w.app.approveSettlement(fin("fin-1"), s.settlementId), "SECOND_APPROVER_REQUIRED");
  assert.equal((await w.app.approveSettlement(fin("fin-2"), s.settlementId)).state, "APPROVED");
  await rejectsCode(w.app.releaseSettlement(fin("fin-2"), s.settlementId), "OPEN_EXCEPTIONS");
  const clean = await w.app.prepareSettlement(fin("fin-1"), { from: "2026-01-01", to: "2026-01-31" }); await w.app.approveSettlement(fin("fin-2"), clean.settlementId);
  assert.equal((await w.app.releaseSettlement(fin("fin-2"), clean.settlementId)).state, "RELEASED");
  await rejectsCode(w.app.reconcileRun(who.reception(S.orgId), { from: today(), to: today() }), "FORBIDDEN");
});
