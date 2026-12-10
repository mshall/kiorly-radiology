import { test } from "node:test";
import assert from "node:assert/strict";
import { buildJournal, type Billed } from "../src/posting.ts";

const window = { cutover: "2027-01-01", from: "2027-01-01", to: "2027-12-31" };
const doc = (d: Partial<Billed>): Billed => ({ ref: "D1", currency: "EGP", deliveredOn: "2027-01-10", patientMinor: 100_000, payerMinor: 0, taxMinor: 0, collections: [], ...d });
const pay = (on: string, amountMinor: number, debtor: "PATIENT" | "PAYER" = "PATIENT", ref = "P1") => ({ ref, on, debtor, account: "CASH" as const, amountMinor });
const net = (docs: Billed[]) => buildJournal(docs, window).netDebitByAccountMinor.EGP!;

// the worked examples of ADR-113
test("A: self-pay is revenue once, and collecting it creates none", () => {
  assert.deepEqual(net([doc({ collections: [pay("2027-01-11", 100_000)] })]), { PATIENT_RECEIVABLE: 0, REVENUE: -100_000, CASH: 100_000 });
});

test("B and C: insured with co-payment; a payer overpayment stays unallocated", () => {
  const t = net([doc({ patientMinor: 20_000, payerMinor: 80_000, collections: [pay("2027-01-10", 20_000), pay("2027-02-01", 90_000, "PAYER", "P2")] })]);
  assert.deepEqual([t.REVENUE, t.CASH, t.PATIENT_RECEIVABLE, t.PAYER_RECEIVABLE, t.UNALLOCATED_RECEIPTS], [-100_000, 110_000, 0, 0, -10_000]);
});

test("D: a refund reduces revenue and needs a different approver", () => {
  const refund = { ref: "R1", on: "2027-01-12", account: "CASH" as const, amountMinor: 100_000, requestedBy: "u1", approvedBy: "u2" };
  const ok = buildJournal([doc({ collections: [pay("2027-01-10", 100_000)], refunds: [refund] })], window);
  assert.deepEqual([ok.netDebitByAccountMinor.EGP!.REFUNDS_AND_RETURNS, ok.netDebitByAccountMinor.EGP!.REFUNDS_PAYABLE, ok.netDebitByAccountMinor.EGP!.CASH, ok.exceptions.length], [100_000, 0, 0, 0]);
  assert.equal(buildJournal([doc({ refunds: [{ ...refund, approvedBy: "u1" }] })], window).exceptions[0]!.code, "REFUND_WITHOUT_SECOND_PERSON");
});

test("F: a deposit is a liability until delivery, then applied", () => {
  const d = doc({ deliveredOn: "2027-02-05", collections: [pay("2027-01-20", 30_000)] });
  assert.deepEqual(buildJournal([d], { ...window, to: "2027-01-31" }).netDebitByAccountMinor.EGP, { CASH: 30_000, CUSTOMER_DEPOSITS: -30_000 });
  assert.deepEqual([net([d]).CUSTOMER_DEPOSITS, net([d]).PATIENT_RECEIVABLE, net([d]).REVENUE], [0, 70_000, -100_000]);
});

test("nothing before the cut-over is posted, and keys repeat exactly", () => {
  const old = doc({ deliveredOn: "2026-12-20", collections: [pay("2027-01-03", 100_000)] });
  const j = buildJournal([old], window);
  assert.deepEqual(j.entries.map((e) => e.key), ["COLLECTION:P1"]);
  assert.equal(j.netDebitByAccountMinor.EGP!.REVENUE, undefined);
  assert.deepEqual(buildJournal([old], window).entries, j.entries);
  assert.throws(() => buildJournal([old], { ...window, cutover: "2027-01-15" }), RangeError);
});

test("every entry balances, voids reverse delivery and currencies never mix", () => {
  const j = buildJournal([doc({ voidedOn: "2027-01-15", taxMinor: 14_000 }), doc({ ref: "D2", currency: "SAR" })], window);
  for (const e of j.entries) assert.equal(e.lines.reduce((a, l) => a + l.debitMinor - l.creditMinor, 0), 0, e.key);
  assert.deepEqual(j.netDebitByAccountMinor.EGP, { PATIENT_RECEIVABLE: 0, REVENUE: 0, RECORDED_TAX: 0 });
  const paid = buildJournal([doc({ voidedOn: "2027-01-15", collections: [pay("2027-01-10", 100_000)] })], window);
  assert.ok(Object.values(paid.netDebitByAccountMinor.EGP!).every((v) => v === 0));
  assert.deepEqual(buildJournal([], window, [{ ref: "A1", on: "2027-01-05", currency: "EGP", debtor: "PATIENT", account: "CASH", amountMinor: 500 }]).netDebitByAccountMinor.EGP, { CASH: 500, PATIENT_RECEIVABLE: -500 });
  assert.equal(j.netDebitByAccountMinor.SAR!.REVENUE, -100_000);
});
