import test from "node:test";
import assert from "node:assert/strict";
import { draftInvoice, issueInvoice, recordReceipt, paidNet } from "../src/index.ts";

// Gate D: money goes back the way it came. A refund cannot exceed what was paid by that same method (a cash refund of a card payment would pay out cash that
// never came in and drive the cash drawer negative).
const T = "2027-02-10T08:00:00.000Z";
const base = () => issueInvoice(draftInvoice({ id: "i", number: "INV-000001", patientRef: "p", currency: "EGP", lines: [{ id: "L1", code: "KD-EXAM", qty: 1, unitMinor: 10000, discountMinor: 0 }], at: T, by: "u" }), T);
const rc = (key: string, kind: "PAYMENT" | "REFUND", amountMinor: number, method: "CASH" | "CARD") => ({ id: key, kind, amountMinor, method, at: T, by: "u", key });

test("a refund by a method that took no money (or less) is refused; by the paying method it is allowed up to what that method took", () => {
  let inv = recordReceipt(base(), rc("p1", "PAYMENT", 6000, "CARD"));
  assert.throws(() => recordReceipt(inv, rc("r1", "REFUND", 1, "CASH")), (e: { code?: string }) => e.code === "REFUND_TOO_LARGE");
  inv = recordReceipt(inv, rc("p2", "PAYMENT", 2000, "CASH"));
  assert.throws(() => recordReceipt(inv, rc("r2", "REFUND", 2001, "CASH")), (e: { code?: string }) => e.code === "REFUND_TOO_LARGE");
  inv = recordReceipt(inv, rc("r3", "REFUND", 2000, "CASH")); inv = recordReceipt(inv, rc("r4", "REFUND", 6000, "CARD"));
  assert.equal(paidNet(inv), 0);
  assert.throws(() => recordReceipt(inv, rc("r5", "REFUND", 1, "CARD")), (e: { code?: string }) => e.code === "REFUND_TOO_LARGE");
});
