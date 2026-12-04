// KVF S24 Kiorly Pay glue with a fake gateway and a fake SQL client (DB-free).
import test from "node:test";
import assert from "node:assert/strict";
import { DomainError, cancelOpenIntents, payClientOf, payError, payKey, paymentsWithRefunds, recordRefundRequest, refundCheck, requestRefund, startPaymentLink } from "../src/index.ts";
import type { PayClientPort } from "../src/index.ts";

const calls: { op: string; key?: string; body?: unknown }[] = [];
let fail: unknown = null; let linkUrl = "https://pay.kiorex.example/checkout/abc"; let noIntent = false;
const gw: PayClientPort = {
  async createIntent() { throw new Error("unused"); },
  async createPaymentLink(x: any, c?: any) { calls.push({ op: "link", key: c?.idempotencyKey, body: x }); if (fail) throw fail; return { id: "lnk_1", url: linkUrl, ...(noIntent ? {} : { intentId: "pi_1" }) } as never; },
  async getIntent(id) { return { id, status: "REQUIRES_METHOD" }; },
  async cancelIntent(id, _x, c) { calls.push({ op: "cancel", key: c?.idempotencyKey }); if (id === "pi_paid") throw Object.assign(new Error("gone"), { status: 409, body: { code: "ALREADY_CAPTURED" } }); return { id, status: "CANCELED" }; },
  async createRefund(intentId, x, c) { calls.push({ op: "refund", key: c?.idempotencyKey, body: x }); if (fail) throw fail; return { id: `rf_${intentId}`, status: "REQUESTED", amountMinor: x.amountMinor ?? 0 }; },
};
const payments = [
  { org_id: "o1", intent_id: "pi_1", subject_type: "radiology_booking", subject_id: "b1", purpose: "FULL", model: "STANDALONE", amount_minor: 10000, captured_minor: 10000, refunded_minor: 0, currency: "EGP", status: "SUCCEEDED", checkout_url: "https://pay/x", created_at: 1 },
  { org_id: "o1", intent_id: "pi_open", subject_type: "radiology_booking", subject_id: "b1", purpose: "DEPOSIT", model: "STANDALONE", amount_minor: 5000, captured_minor: 0, refunded_minor: 0, currency: "EGP", status: "REQUIRES_METHOD", checkout_url: null, created_at: 2 },
  { org_id: "o1", intent_id: "pi_paid", subject_type: "radiology_booking", subject_id: "b1", purpose: "DEPOSIT", model: "STANDALONE", amount_minor: 5000, captured_minor: 0, refunded_minor: 0, currency: "EGP", status: "PROCESSING", checkout_url: null, created_at: 3 },
];
const refunds: { refund_id: string; intent_id: string; amount_minor: number; status: string }[] = [{ refund_id: "rf_old", intent_id: "pi_1", amount_minor: 3000, status: "REQUESTED" }];
const sql = { async query(q: string, p: any[] = []) {
  if (q.startsWith("select intent_id, captured_minor from online_payments")) return { rows: payments.filter((r) => r.org_id === p[0] && r.intent_id === p[1] && r.subject_type === p[2] && r.subject_id === p[3]), rowCount: 0 };
  if (q.startsWith("select coalesce(sum(amount_minor)")) { const xs = refunds.filter((r) => r.intent_id === p[1] && r.status !== "FAILED"); return { rows: [{ s: xs.reduce((a, r) => a + r.amount_minor, 0), n: xs.length }], rowCount: 1 }; }
  if (q.startsWith("insert into online_refunds")) { if (!refunds.some((r) => r.refund_id === p[1])) refunds.push({ refund_id: p[1], intent_id: p[2], amount_minor: p[3], status: "REQUESTED" }); return { rows: [], rowCount: 1 }; }
  if (q.startsWith("select * from online_payments")) return { rows: payments.filter((r) => r.org_id === p[0] && r.subject_type === p[1] && r.subject_id === p[2]), rowCount: 0 };
  if (q.startsWith("select refund_id, intent_id")) return { rows: refunds.filter((r) => (p[1] as string[]).includes(r.intent_id)), rowCount: 0 };
  if (q.startsWith("select intent_id from online_payments")) return { rows: payments.filter((r) => r.subject_id === p[2] && r.captured_minor === 0 && !(p[3] as string[]).includes(r.status)), rowCount: 0 };
  throw new Error(`unexpected sql ${q.slice(0, 50)}`);
} };
const db = { tenant: <T>(_o: string, fn: (c: typeof sql) => Promise<T>) => fn(sql), system: <T>(fn: (c: typeof sql) => Promise<T>) => fn(sql) };

test("client and errors: not configured, gateway refusal code, unreachable; no secret or payload in messages", () => {
  assert.throws(() => payClientOf(null)(), (e: DomainError) => e.code === "PAY_NOT_CONFIGURED");
  assert.throws(() => payError({ status: 422, body: { code: "AMOUNT_TOO_LOW" } }), (e: DomainError) => e.code === "PAY_AMOUNT_TOO_LOW");
  assert.throws(() => payError({ status: 422, body: { code: "<script>" } }), (e: DomainError) => e.code === "PAY_UNAVAILABLE", "an odd code is not echoed");
  assert.throws(() => payError(new Error("ECONNRESET secret=abc")), (e: DomainError) => e.code === "PAY_UNAVAILABLE" && !e.message.includes("secret"));
  assert.equal(payKey("rad", "b 1", "FULL", 0), "rad.b_1.FULL.0");
});

test("pay link: intent id required, checkout host allow-listed, refusals mapped, idempotency key passed", async () => {
  const r = await startPaymentLink(gw, { orgId: "o1", merchantId: "m_a", subject: { type: "radiology_booking", id: "b1" }, amountMinor: 5000, currency: "EGP", idempotencyKey: "rad.b1.DEPOSIT.0" });
  assert.deepEqual(r, { intentId: "pi_1", checkoutUrl: "https://pay.kiorex.example/checkout/abc", status: "REQUIRES_METHOD" }); assert.equal(calls.at(-1)!.key, "rad.b1.DEPOSIT.0");
  noIntent = true; await assert.rejects(startPaymentLink(gw, { orgId: "o1", merchantId: "m", subject: { type: "t", id: "b1" }, amountMinor: 1, currency: "EGP", idempotencyKey: "k" }), (e: DomainError) => e.code === "PAY_UNAVAILABLE"); noIntent = false;
  process.env.PAY_REDIRECT_HOSTS = "pay.kiorex.example"; linkUrl = "https://evil.example/pay"; await assert.rejects(startPaymentLink(gw, { orgId: "o1", merchantId: "m", subject: { type: "t", id: "b1" }, amountMinor: 1, currency: "EGP", idempotencyKey: "k" }), (e: DomainError) => e.code === "CHECKOUT_HOST_NOT_ALLOWED"); linkUrl = "https://pay.kiorex.example/checkout/abc"; delete process.env.PAY_REDIRECT_HOSTS;
  fail = { status: 409, body: { code: "MERCHANT_INACTIVE" } }; await assert.rejects(startPaymentLink(gw, { orgId: "o1", merchantId: "m", subject: { type: "t", id: "b1" }, amountMinor: 1, currency: "EGP", idempotencyKey: "k" }), (e: DomainError) => e.code === "PAY_MERCHANT_INACTIVE"); fail = null;
  await assert.rejects(startPaymentLink(gw, { orgId: "o1", merchantId: "m", subject: { type: "t", id: "b1" }, amountMinor: 0, currency: "EGP", idempotencyKey: "k" }), (e: DomainError) => e.code === "NOTHING_DUE");
});

test("refund: never more than captured counting requested refunds; codes per product; a fixed label goes to the gateway; recorded once", async () => {
  const base = { orgId: "o1", intentId: "pi_1", subjectType: "radiology_booking", subjectId: "b1" };
  await assert.rejects(refundCheck(sql, { ...base, amountMinor: 7001, reason: "patient asked" }), (e: DomainError) => e.code === "REFUND_EXCEEDS_PAID");
  await assert.rejects(refundCheck(sql, { ...base, amountMinor: 7001, reason: "patient asked" }, { tooLarge: "REFUND_TOO_LARGE" }), (e: DomainError) => e.code === "REFUND_TOO_LARGE");
  await assert.rejects(refundCheck(sql, { ...base, amountMinor: -1, reason: "patient asked" }, { badInput: "BAD_REQUEST" }), (e: DomainError) => e.code === "BAD_REQUEST");
  await assert.rejects(refundCheck(sql, { ...base, amountMinor: 100, reason: "x" }), (e: DomainError) => e.code === "REASON_REQUIRED");
  await assert.rejects(refundCheck(sql, { ...base, subjectId: "other", amountMinor: 100, reason: "patient asked" }), (e: DomainError) => e.code === "NOT_FOUND");
  const ck = await refundCheck(sql, { ...base, amountMinor: 7000, reason: "  patient asked  " }); assert.deepEqual(ck, { intentId: "pi_1", amountMinor: 7000, n: 2, reason: "patient asked" });
  const rf = await requestRefund(gw, { orgId: "o1", intentId: ck.intentId, amountMinor: ck.amountMinor, label: "booking refund", idempotencyKey: payKey("rad.refund", ck.intentId, ck.n) });
  assert.equal((calls.at(-1)!.body as any).reason, "booking refund"); assert.equal(calls.at(-1)!.key, "rad.refund.pi_1.2");
  const a = await recordRefundRequest(sql, { orgId: "o1", ...rf, intentId: "pi_1", amountMinor: 7000, reason: ck.reason, now: "2027-02-10T08:00:00.000Z" }); await recordRefundRequest(sql, { orgId: "o1", ...rf, intentId: "pi_1", amountMinor: 7000, reason: ck.reason, now: "2027-02-10T08:00:00.000Z" });
  assert.equal(a.status, "REQUESTED"); assert.equal(refunds.filter((r) => r.refund_id === rf.refundId).length, 1);
  fail = { status: 503 }; await assert.rejects(requestRefund(gw, { orgId: "o1", intentId: "pi_1", amountMinor: 1, label: "x", idempotencyKey: "k" }), (e: DomainError) => e.code === "PAY_UNAVAILABLE"); fail = null;
});

test("list with refunds; cancelling a subject's open intents asks the gateway once per open intent and ignores refusals; no client = nothing to do", async () => {
  const list = await paymentsWithRefunds(sql, "o1", "radiology_booking", "b1");
  assert.equal(list.length, 3); assert.equal(list[0]!.refunds.length, 2); assert.equal(list[0]!.payUrl, "https://pay/x");
  const before = calls.filter((c) => c.op === "cancel").length;
  assert.equal(await cancelOpenIntents(gw, db, { orgId: "o1", subjectType: "radiology_booking", subjectId: "b1", keyPrefix: "rad" }), 2);
  assert.deepEqual(calls.filter((c) => c.op === "cancel").slice(before).map((c) => c.key), ["rad.cancel.pi_open", "rad.cancel.pi_paid"]);
  assert.equal(await cancelOpenIntents(null, db, { orgId: "o1", subjectType: "radiology_booking", subjectId: "b1", keyPrefix: "rad" }), 0);
});
