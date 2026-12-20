// WS5 Kiorly Pay for Radiology (G5), end to end over HTTP: the real @kiorly/pay-contract 1.2.0 client, signed with @kiorly/contracts signControlPlaneRequest, talks to a
// stand-in of the WS2 product API that checks the product-key HMAC and the Idempotency-Key exactly as the platform does; the stand-in answers with signed product
// callbacks (signWebhook) whose envelopes are validated against the published contract events before they are sent. Synthetic data only; no real gateway.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { CONTROL_PLANE_PRODUCT_KEY_HEADER, signControlPlaneRequest, signWebhook, validateEvent, verifyControlPlaneRequest, verifyWebhook } from "@kiorly/contracts";
import { createPayClient } from "@kiorly/pay-contract/client";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

const PRODUCT_KEY = "kiorly-radiology", PRODUCT_SECRET = "synthetic-product-secret-0123456789", CB = "synthetic-callback-secret-0123456789abcd", CB_OLD = "synthetic-old-callback-secret-0123456789ab";

// ---------------------------------------------------------------- stand-in of the WS2 product API (only what WS5 uses)
type Intent = { id: string; orgId: string; merchantId: string; subject: { type: string; id: string }; amountMinor: number; currency: string; status: string; captured: number; refunded: number; seq: number };
const intents = new Map<string, Intent>(); const byKey = new Map<string, unknown>(); const calls: { path: string; body: string }[] = []; const canceled: string[] = [];
let payUp = true;
const pay = createServer((req, res) => {
  let body = ""; req.on("data", (x) => (body += x)); req.on("end", () => {
    const send = (s: number, o: unknown) => { res.statusCode = s; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
    if (!payUp) return send(503, { code: "INTERNAL", message: "down" });
    const v = verifyControlPlaneRequest({ secret: PRODUCT_SECRET, method: req.method!, path: req.url!, body, headers: req.headers as never });
    if (!v.ok || req.headers[CONTROL_PLANE_PRODUCT_KEY_HEADER.toLowerCase()] !== PRODUCT_KEY) return send(401, { code: "UNKNOWN_PRODUCT_KEY", message: "bad signature" });
    calls.push({ path: req.url!, body });
    const key = req.headers["idempotency-key"] as string | undefined; if (req.method === "POST" && !key) return send(400, { code: "IDEMPOTENCY_KEY_REQUIRED" });
    if (key && byKey.has(`${req.url}|${key}`)) return send(201, byKey.get(`${req.url}|${key}`));
    const b = body ? JSON.parse(body) : {}; const base = "/api/v1/kiorly-pay/v1";
    let m: RegExpMatchArray | null;
    if (req.url === `${base}/payment-links`) { // kiorly-marketplace c4f93d02: the link's intent is created up front and returned as intentId
      const intentId = `pi_${randomUUID().slice(0, 8)}`; const it: Intent = { id: intentId, orgId: b.merchantRef.orgId, merchantId: b.merchantRef.merchantId, subject: b.subject, amountMinor: b.amount.amountMinor, currency: b.amount.currency, status: "REQUIRES_METHOD", captured: 0, refunded: 0, seq: 0 };
      intents.set(intentId, it); const id = `pl_${randomUUID().slice(0, 8)}`; const out = { id, intentId, url: `https://pay.example/l/${id}`, qr: { kind: "LINK", content: `https://pay.example/l/${id}` }, expiresAt: new Date(Date.now() + 72 * 3600e3).toISOString(), status: "ACTIVE" };
      byKey.set(`${req.url}|${key}`, out); return send(201, out);
    }
    if (req.url === `${base}/payment-intents`) {
      const id = `pi_${randomUUID().slice(0, 8)}`; const it: Intent = { id, orgId: b.merchantRef.orgId, merchantId: b.merchantRef.merchantId, subject: b.subject, amountMinor: b.amount.amountMinor, currency: b.amount.currency, status: "REQUIRES_ACTION", captured: 0, refunded: 0, seq: 0 };
      intents.set(id, it); const out = { id, status: it.status, amount: b.amount, refundedMinor: 0, captureMode: "AUTO", subject: b.subject, nextAction: { type: "redirect", url: `https://pay.example/checkout/${id}` }, createdAt: new Date().toISOString() };
      byKey.set(`${req.url}|${key}`, out); return send(201, out);
    }
    if ((m = req.url!.match(/\/payment-intents\/([^/]+)\/refunds$/))) {
      const it = intents.get(m[1]!)!; if (b.amountMinor > it.captured - it.refunded) return send(400, { code: "REFUND_EXCEEDS_CAPTURE" });
      const out = { id: `rf_${randomUUID().slice(0, 8)}`, paymentId: it.id, amountMinor: b.amountMinor, status: "REQUESTED" }; byKey.set(`${req.url}|${key}`, out); return send(201, out);
    }
    if ((m = req.url!.match(/\/payment-intents\/([^/]+)\/cancel$/))) { canceled.push(m[1]!); const it = intents.get(m[1]!)!; it.status = "CANCELED"; return send(200, { id: it.id, status: "CANCELED" }); }
    send(404, { code: "PAYMENT_NOT_FOUND" });
  });
});
let w: World; let base = ""; let srv: ReturnType<typeof buildServer>; let S: Site;
/** A signed product callback, validated against the published contract first (so the stand-in cannot invent a shape). */
async function callback(type: "PaymentIntentStatusChanged" | "PaymentRefundStatusChanged", data: Record<string, unknown>, o: { secret?: string; eventId?: string } = {}) {
  const env = { eventId: o.eventId ?? `ev_${randomUUID()}`, type, aggregateType: type === "PaymentIntentStatusChanged" ? "PaymentIntent" : "PaymentRefund", aggregateId: String(type === "PaymentIntentStatusChanged" ? data.intentId : data.refundId), occurredAt: new Date().toISOString(), data: { occurredAt: new Date().toISOString(), ...data } };
  const v = validateEvent(type, env) as { valid: boolean; errors?: string[] }; assert.ok(v.valid, `contract: ${(v.errors ?? []).join("; ")}`);
  const raw = JSON.stringify(env); const s = signWebhook({ secret: o.secret ?? CB, body: raw, eventType: type });
  const r = await fetch(`${base}/v1/pay/callbacks`, { method: "POST", headers: { ...s.headers, "x-kiorly-event-id": env.eventId }, body: raw });
  return { status: r.status, body: await r.json(), eventId: env.eventId };
}
const intentEvent = (it: Intent, status: string, seq: number, extra: Record<string, unknown> = {}) => ({ intentId: it.id, status, captureMode: "AUTO", capturedMinor: it.captured, refundedMinor: it.refunded, merchantRef: { product: "RADIOLOGY", orgId: it.orgId, merchantId: it.merchantId }, subject: it.subject, amountMinor: it.amountMinor, currency: it.currency, sequence: seq, ...extra });
const capture = async (id: string, seq = 2) => { const it = intents.get(id)!; it.captured = it.amountMinor; it.status = "SUCCEEDED"; return callback("PaymentIntentStatusChanged", intentEvent(it, "SUCCEEDED", seq, { previousStatus: "REQUIRES_ACTION", methodFamily: "card" })); };
const call = async (p: unknown, method: string, path: string, body?: unknown) => { const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${w.tokens.sign(p as never, 600)}` }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const sql = async (q: string, a: unknown[] = []) => (await w.db.system((c) => c.query(q, a as never[]))).rows as any[];
const fin = (o: string) => ({ ...who.admin(o), permissions: [...who.admin(o).permissions, "radiology.finance.view"] });
const FLAGS = ["radiology.enabled", "radiology.marketplace", "radiology.kiorly_pay"];
const enable = (s: Site) => w.app.setConfig(who.kiorly(s.orgId), "flags", { enabled: FLAGS, gateEvidence: Object.fromEntries(FLAGS.map((f) => [f, "TEST-GATE"])) }, "enable");
const merchants = (s: Site) => w.app.setConfig(who.kiorly(s.orgId), "kiorly_pay", { standaloneMerchantId: `m_a_${s.orgId}`, marketplaceMerchantId: `m_b_${s.orgId}`, currency: "EGP", country: "EG" }, "onboarded with Kiorly Pay");
const daySlot = (k: number) => { const s = new Date(Date.UTC(2027, 0, 11 + Math.floor(k / 8), 8 + (k % 8) * 1, 0)); return { start: s.toISOString(), end: new Date(s.getTime() + 30 * 60000).toISOString() }; };
let n = 0; const booking = async (s: Site, channel: "DIRECT" | "KIORLY" = "DIRECT") => {
  const r = who.reception(s.orgId); const b = await w.app.createBooking(r, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...daySlot(n++) }); // one booking per hour, a new day every 8 bookings
  if (channel === "KIORLY") await sql("update bookings set channel='KIORLY' where id=$1", [b.bookingId]);
  return { id: b.bookingId as string, amount: Number((await sql("select amount_minor from payments where booking_id=$1", [b.bookingId]))[0].amount_minor) };
};
const payment = async (bookingId: string) => (await sql("select state, paid_minor, refunded_minor from payments where booking_id=$1", [bookingId]))[0];
const psp = async (org: string, model: string) => { const r = await sql("select coalesce(sum(case when debit_account=$2 then amount_minor else 0 end),0)::bigint d, coalesce(sum(case when credit_account=$2 then amount_minor else 0 end),0)::bigint c from ledger_entries where org_id=$1", [org, `PSP:${model}`]); return Number(r[0].d) - Number(r[0].c); };

before(async () => {
  await new Promise<void>((r) => pay.listen(0, "127.0.0.1", () => r())); const payUrl = `http://127.0.0.1:${(pay.address() as AddressInfo).port}`;
  w = await createWorld(() => ({ payClient: createPayClient({ baseUrl: payUrl, productKey: PRODUCT_KEY, productSecret: PRODUCT_SECRET, signer: signControlPlaneRequest as never }) as never, payCallbackSecrets: [CB, CB_OLD], payVerify: verifyWebhook }));
  srv = buildServer(w.app, w.tokens); await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r())); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "kpay" });
  await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US"], "walk-in policy for the test");
});
after(async () => { srv.close(); pay.close(); await w.close(); });

test("off by default: starting an online payment is FEATURE_DISABLED; the merchant mapping is set only by a Kiorly administrator, model A and B never share a merchant", async () => {
  const b = await booking(S);
  assert.equal((await call(who.reception(S.orgId), "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "DEPOSIT" })).body.error, "FEATURE_DISABLED");
  await enable(S);
  assert.equal((await call(who.reception(S.orgId), "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "DEPOSIT" })).body.error, "ONLINE_PAY_NOT_CONFIGURED");
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "kiorly_pay", { standaloneMerchantId: "m_x" }, "self-service"), "FORBIDDEN");
  await rejectsCode(w.app.setConfig(who.kiorly(S.orgId), "kiorly_pay", { standaloneMerchantId: "m_same", marketplaceMerchantId: "m_same" }, "x"), "INVALID_CONFIG");
  await merchants(S); assert.equal(calls.length, 0, "nothing reached Kiorly Pay before it was switched on and configured");
});

test("model A deposit: the intent names the centre's own merchant, carries only ids and the purpose; nothing changes until the signed callback, then exactly once", async () => {
  const b = await booking(S); const rc = who.reception(S.orgId);
  const r = await call(rc, "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "DEPOSIT" }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.model, "STANDALONE"); assert.equal(r.body.amountMinor, Math.floor(b.amount / 2)); assert.match(r.body.payUrl, /^https:\/\/pay\.example\/l\//); assert.match(calls.at(-1)!.path, /\/payment-links$/, "a Kiorly Pay payment link"); const lb = JSON.parse(calls.at(-1)!.body); assert.equal(lb.expiresInSec, 259200); assert.deepEqual(Object.keys(lb).sort(), ["amount", "expiresInSec", "merchantRef", "subject"], "only the fields the link API accepts (pay-contract 1.3.0)");
  const req = JSON.parse(calls.at(-1)!.body); assert.deepEqual(req.merchantRef, { orgId: S.orgId, merchantId: `m_a_${S.orgId}` }); assert.deepEqual(req.subject, { type: "radiology_booking", id: b.id }); assert.equal(req.metadata, undefined, "the link body carries no metadata");
  for (const needle of ["Synthetic Patient", S.patientKey, "ultrasound", "Abdominal"]) assert.ok(!calls.at(-1)!.body.includes(needle), `no ${needle} sent to the gateway`);
  assert.equal((await call(rc, "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "DEPOSIT" })).body.intentId, r.body.intentId, "a second start returns the open intent");
  assert.equal((await payment(b.id)).state, "UNPAID", "a created intent (or a visit to the pay link) is not a payment");
  const it = intents.get(r.body.intentId)!;
  assert.equal((await callback("PaymentIntentStatusChanged", intentEvent(it, "REQUIRES_ACTION", 1))).body.outcome, "APPLIED");
  assert.equal((await payment(b.id)).state, "UNPAID");
  const cap = await capture(it.id); assert.equal(cap.body.outcome, "APPLIED");
  assert.deepEqual({ ...(await payment(b.id)) }, { state: "DEPOSIT_PAID", paid_minor: String(Math.floor(b.amount / 2)), refunded_minor: "0" });
  const again = await fetch(`${base}/v1/pay/callbacks`, { method: "POST", headers: { ...signWebhook({ secret: CB, body: JSON.stringify({ eventId: cap.eventId }), eventType: "x" }).headers }, body: JSON.stringify({ eventId: cap.eventId }) }); assert.equal(again.status, 400, "a body that is not a contract event is refused");
  const dup = await callback("PaymentIntentStatusChanged", intentEvent(it, "SUCCEEDED", 2), { eventId: cap.eventId }); assert.equal(dup.body.outcome, "DUPLICATE");
  assert.equal(await psp(S.orgId, "STANDALONE"), Math.floor(b.amount / 2), "posted once to the model A account"); assert.equal(await psp(S.orgId, "MARKETPLACE"), 0);
});

test("full payment after the deposit closes the booking; the ledger mirrors exactly the captured money", async () => {
  const b = await booking(S); const rc = who.reception(S.orgId);
  const d = await call(rc, "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "DEPOSIT" }); await capture(d.body.intentId);
  const before = await psp(S.orgId, "STANDALONE");
  const f = await call(rc, "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "FULL" }); assert.equal(f.body.amountMinor, b.amount - Math.floor(b.amount / 2));
  await capture(f.body.intentId); assert.equal((await payment(b.id)).state, "PAID"); assert.equal(Number((await payment(b.id)).paid_minor), b.amount);
  assert.equal(await psp(S.orgId, "STANDALONE") - before, f.body.amountMinor);
  assert.equal((await call(rc, "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "FULL" })).body.error, "NOTHING_DUE");
});

test("model B stays off: a booking that came through Kiorly cannot be paid online until founder decision FD-R05 (listing, price display, commission); nothing reaches the gateway", async () => {
  const b = await booking(S, "KIORLY"); const before = calls.length;
  const r = await call(who.reception(S.orgId), "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "FULL" });
  assert.equal(r.status, 409); assert.equal(r.body.error, "MARKETPLACE_PAYMENT_NOT_ENABLED");
  assert.equal(calls.length, before, "no intent was created"); assert.equal(await psp(S.orgId, "MARKETPLACE"), 0);
  const direct = await booking(S); assert.equal((await call(who.reception(S.orgId), "POST", `/v1/bookings/${direct.id}/online-payments`, { purpose: "DEPOSIT" })).body.model, "STANDALONE", "model A is unaffected");
});

test("out of order: the capture arrives before the session event; the older event never overwrites it and the money is posted once", async () => {
  const b = await booking(S); const r = await call(who.reception(S.orgId), "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "FULL" }); const it = intents.get(r.body.intentId)!;
  const before = await psp(S.orgId, "STANDALONE");
  await capture(it.id, 2);
  const late = await callback("PaymentIntentStatusChanged", { ...intentEvent(it, "REQUIRES_ACTION", 1), capturedMinor: 0 }); assert.equal(late.body.outcome, "STALE");
  assert.equal((await sql("select status from online_payments where intent_id=$1", [it.id]))[0].status, "SUCCEEDED");
  assert.equal(await psp(S.orgId, "STANDALONE") - before, b.amount);
});

test("refunds: requested here, posted only when the refund's own event succeeds, mirroring the capture; never more than captured; a failed refund posts nothing", async () => {
  const b = await booking(S); const r = await call(who.reception(S.orgId), "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "FULL" }); await capture(r.body.intentId);
  const it = intents.get(r.body.intentId)!; const f = fin(S.orgId); const before = await psp(S.orgId, "STANDALONE");
  const q1 = await call(f, "POST", `/v1/bookings/${b.id}/online-payments/${it.id}/refunds`, { amountMinor: 1000, reason: "patient cancelled the study" }); assert.equal(q1.status, 200, JSON.stringify(q1.body));
  assert.equal((await payment(b.id)).state, "PAID", "a requested refund moves nothing");
  assert.equal((await call(f, "POST", `/v1/bookings/${b.id}/online-payments/${it.id}/refunds`, { amountMinor: b.amount, reason: "too much" })).body.error, "REFUND_EXCEEDS_PAID", "pending refunds count");
  const ev = { refundId: q1.body.refundId, intentId: it.id, merchantRef: { product: "RADIOLOGY", orgId: S.orgId, merchantId: it.merchantId }, subject: it.subject, amountMinor: 1000, currency: "EGP" };
  await callback("PaymentRefundStatusChanged", { ...ev, status: "SUCCEEDED", sequence: 3 });
  const dup = await callback("PaymentRefundStatusChanged", { ...ev, status: "SUCCEEDED", sequence: 4 }); assert.equal(dup.body.outcome, "STALE", "a succeeded refund is final");
  assert.equal((await payment(b.id)).state, "PARTIALLY_REFUNDED"); assert.equal(await psp(S.orgId, "STANDALONE") - before, -1000);
  const mirror = (await sql("select mirrors_key from ledger_entries where posting_key=$1", [`online-refund:${q1.body.refundId}`]))[0]; assert.match(mirror.mirrors_key, new RegExp(`^online:${it.id}:captured:`));
  const q2 = await call(f, "POST", `/v1/bookings/${b.id}/online-payments/${it.id}/refunds`, { amountMinor: 500, reason: "second part" });
  await callback("PaymentRefundStatusChanged", { ...ev, refundId: q2.body.refundId, amountMinor: 500, status: "FAILED", sequence: 5 });
  assert.equal(await psp(S.orgId, "STANDALONE") - before, -1000, "a failed refund posts nothing");
  await rejectsCode(w.app.refund(f as never, b.id, 500, "front-desk-refund-1"), "REFUND_EXCEEDS_PAID"); // the front-desk refund never returns gateway money
});

test("with the flag switched off, no new payment starts, but a payment already made stays serviceable: its refund is requested and its callback applied", async () => {
  const b = await booking(S); const r = await call(who.reception(S.orgId), "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "FULL" }); assert.equal(r.status, 200, JSON.stringify(r.body)); await capture(r.body.intentId);
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace"], gateEvidence: { "radiology.enabled": "TEST-GATE", "radiology.marketplace": "TEST-GATE" } }, "pause Kiorly Pay");
  try {
    const b2 = await booking(S); assert.equal((await call(who.reception(S.orgId), "POST", `/v1/bookings/${b2.id}/online-payments`, { purpose: "FULL" })).body.error, "FEATURE_DISABLED");
    const q = await call(fin(S.orgId), "POST", `/v1/bookings/${b.id}/online-payments/${r.body.intentId}/refunds`, { amountMinor: 500, reason: "refund after pause" }); assert.equal(q.status, 200, JSON.stringify(q.body));
    const it = intents.get(r.body.intentId)!;
    assert.equal((await callback("PaymentRefundStatusChanged", { refundId: q.body.refundId, intentId: it.id, merchantRef: { product: "RADIOLOGY", orgId: S.orgId, merchantId: it.merchantId }, subject: it.subject, amountMinor: 500, currency: "EGP", status: "SUCCEEDED", sequence: 9 })).body.outcome, "APPLIED");
    assert.equal((await payment(b.id)).state, "PARTIALLY_REFUNDED");
  } finally { await enable(S); }
});

test("callbacks are authenticated and scoped: bad signature 401, the previous secret still works during a rotation, another product's event is refused, an unknown intent is recorded and ignored", async () => {
  const b = await booking(S); const r = await call(who.reception(S.orgId), "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "DEPOSIT" }); const it = intents.get(r.body.intentId)!;
  assert.equal((await callback("PaymentIntentStatusChanged", intentEvent(it, "PROCESSING", 1), { secret: "x".repeat(40) })).status, 401);
  assert.equal((await callback("PaymentIntentStatusChanged", intentEvent(it, "PROCESSING", 1), { secret: CB_OLD })).body.outcome, "APPLIED");
  assert.equal((await callback("PaymentIntentStatusChanged", { ...intentEvent(it, "PROCESSING", 2), merchantRef: { product: "DENTAL", orgId: S.orgId } })).status, 403);
  assert.equal((await callback("PaymentIntentStatusChanged", { ...intentEvent(it, "PROCESSING", 3), intentId: "pi_not_ours" })).body.outcome, "UNKNOWN_INTENT");
  assert.equal((await callback("PaymentIntentStatusChanged", { ...intentEvent(it, "SUCCEEDED", 4), amountMinor: 1 })).status, 400, "an amount that is not the one this product asked for is refused");
  assert.equal((await payment(b.id)).state, "UNPAID");
});

test("cancelling a booking cancels its open intent at the gateway; the old synchronous online path is closed while Kiorly Pay is on; Kiorly Pay down charges nothing", async () => {
  const b = await booking(S); const rc = who.reception(S.orgId);
  const r = await call(rc, "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "DEPOSIT" });
  await call(rc, "POST", `/v1/bookings/${b.id}/cancel`, {}); await new Promise((x) => setTimeout(x, 50));
  assert.ok(canceled.includes(r.body.intentId), "the open intent was cancelled");
  const b2 = await booking(S);
  assert.equal((await call(rc, "POST", `/v1/bookings/${b2.id}/pay`, { how: "ONLINE" })).body.error, "USE_KIORLY_PAY");
  payUp = false; try { assert.equal((await call(rc, "POST", `/v1/bookings/${b2.id}/online-payments`, { purpose: "FULL" })).body.error, "PAY_UNAVAILABLE"); } finally { payUp = true; }
  assert.equal((await sql("select count(*)::int n from online_payments where subject_id=$1", [b2.id]))[0].n, 0, "nothing recorded when the gateway did not answer");
});

test("ledger: the organisation still nets to zero and every Kiorly Pay posting has a business fact behind it", async () => {
  const rows = await sql("select debit_account, credit_account, amount_minor, posting_key from ledger_entries where org_id=$1", [S.orgId]);
  const bal = new Map<string, number>(); for (const r of rows) { bal.set(r.debit_account, (bal.get(r.debit_account) ?? 0) + Number(r.amount_minor)); bal.set(r.credit_account, (bal.get(r.credit_account) ?? 0) - Number(r.amount_minor)); }
  assert.equal([...bal.values()].reduce((a, x) => a + x, 0), 0);
  const online = rows.filter((r) => /^online/.test(r.posting_key));
  for (const r of online) { const intent = r.posting_key.split(":")[1]; if (r.posting_key.startsWith("online:")) assert.equal((await sql("select count(*)::int n from online_payments where intent_id=$1 and captured_minor > 0", [intent]))[0].n, 1, r.posting_key); }
  const captured = Number((await sql("select coalesce(sum(captured_minor),0)::bigint s from online_payments where org_id=$1", [S.orgId]))[0].s), refunded = Number((await sql("select coalesce(sum(refunded_minor),0)::bigint s from online_payments where org_id=$1", [S.orgId]))[0].s);
  assert.equal(await psp(S.orgId, "STANDALONE") + await psp(S.orgId, "MARKETPLACE"), captured - refunded, "the PSP accounts equal captured minus refunded, as the gateway reports");
});
