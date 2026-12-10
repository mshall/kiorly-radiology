import { test } from "node:test";
import assert from "node:assert/strict";
import { workQueues } from "../src/insurance-queues.ts";

const c = (claimId: string, status: string, o: object = {}) => ({ claimId, payerRef: "p", currency: "EGP", status, totalMinor: 1000, since: "2027-01-01", ...o });

test("each claim lands where someone has to act; paid and cancelled claims nowhere", () => {
  const r = workQueues([c("d", "DRAFT"), c("s", "SUBMITTED"), c("r", "REJECTED"), c("short", "APPROVED", { approvedMinor: 900, paidMinor: 400 }), c("fresh", "APPROVED", { approvedMinor: 900, since: "2027-02-25" }), c("paid", "PAID"), c("x", "CANCELLED")], [{ id: "pa", payerRef: "p", status: "SUBMITTED", since: "2027-02-01T10:00:00Z" }, { id: "ok", payerRef: "p", status: "APPROVED", since: "2027-02-01" }], "2027-03-01");
  assert.deepEqual(r.summary.map((s) => [s.name, s.count, s.openMinor.EGP ?? 0]), [["toSubmit", 1, 1000], ["awaitingPayer", 1, 1000], ["approvalsPending", 1, 0], ["denied", 1, 1000], ["settlementExceptions", 1, 500], ["overdue", 1, 500], ["appealsOpen", 0, 0]]);
  assert.equal(r.queues.overdue[0]!.id, "short");
});
