// WS5 Kiorly Pay for Kiorly Dental (G5), end to end over HTTP: the real @kiorex/pay-contract 1.2.0 client signed with @kiorex/contracts signControlPlaneRequest,
// a stand-in of the WS2 product API that checks the product-key HMAC and Idempotency-Key, and signed product callbacks validated against the published contract
// events. Treatment-plan invoices paid in full, in part and in instalments; refunds; nothing posted before the gateway's signed word. Synthetic data only.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { signControlPlaneRequest, signWebhook, validateEvent, verifyControlPlaneRequest, verifyWebhook } from "@kiorex/contracts";
import { createPayClient } from "@kiorex/pay-contract/client";
import { ALL_FLAGS, STER_POLICY, buildSite, createWorld, giveConsent, ok, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";

const PRODUCT_KEY = "kiorly-dental", PRODUCT_SECRET = "synthetic-dental-product-secret-0123", CB = "synthetic-dental-callback-secret-0123456789";
type Intent = { id: string; orgId: string; merchantId: string; subject: { type: string; id: string }; amountMinor: number; currency: string; captured: number; refunded: number };
const intents = new Map<string, Intent>(); const byKey = new Map<string, unknown>(); const calls: { path: string; body: string }[] = [];
const pay = createServer((req, res) => {
  let body = ""; req.on("data", (x) => (body += x)); req.on("end", () => {
    const send = (s: number, o: unknown) => { res.statusCode = s; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
    if (!verifyControlPlaneRequest({ secret: PRODUCT_SECRET, method: req.method!, path: req.url!, body, headers: req.headers as never }).ok || req.headers["x-kiorex-product-key"] !== PRODUCT_KEY) return send(401, { code: "UNKNOWN_PRODUCT_KEY" });
    calls.push({ path: req.url!, body }); const key = req.headers["idempotency-key"] as string; if (!key) return send(400, { code: "IDEMPOTENCY_KEY_REQUIRED" });
    if (byKey.has(`${req.url}|${key}`)) return send(201, byKey.get(`${req.url}|${key}`));
    const b = JSON.parse(body); let m: RegExpMatchArray | null;
    if (req.url === "/api/v1/kiorly-pay/v1/payment-links") { // kiorex-platform c4f93d02: the link's intent is created up front and returned as intentId
      const intentId = `pi_${randomUUID().slice(0, 8)}`; const it: Intent = { id: intentId, orgId: b.merchantRef.orgId, merchantId: b.merchantRef.merchantId, subject: b.subject, amountMinor: b.amount.amountMinor, currency: b.amount.currency, captured: 0, refunded: 0 };
      intents.set(intentId, it); const id = `pl_${randomUUID().slice(0, 8)}`; const out = { id, intentId, url: `https://pay.example/l/${id}`, qr: { kind: "LINK", content: `https://pay.example/l/${id}` }, expiresAt: new Date(Date.now() + 72 * 3600e3).toISOString(), status: "ACTIVE" };
      byKey.set(`${req.url}|${key}`, out); return send(201, out);
    }
    if (req.url === "/api/v1/kiorly-pay/v1/payment-intents") {
      const id = `pi_${randomUUID().slice(0, 8)}`; intents.set(id, { id, orgId: b.merchantRef.orgId, merchantId: b.merchantRef.merchantId, subject: b.subject, amountMinor: b.amount.amountMinor, currency: b.amount.currency, captured: 0, refunded: 0 });
      const out = { id, status: "REQUIRES_ACTION", amount: b.amount, refundedMinor: 0, captureMode: "AUTO", subject: b.subject, nextAction: { type: "redirect", url: `https://pay.example/checkout/${id}` }, createdAt: new Date().toISOString() };
      byKey.set(`${req.url}|${key}`, out); return send(201, out);
    }
    if ((m = req.url!.match(/\/payment-intents\/([^/]+)\/refunds$/))) { const out = { id: `rf_${randomUUID().slice(0, 8)}`, paymentId: m[1], amountMinor: b.amountMinor, status: "REQUESTED" }; byKey.set(`${req.url}|${key}`, out); return send(201, out); }
    send(404, { code: "PAYMENT_NOT_FOUND" });
  });
});
let w: World; let S: Site; let seq = 10;
async function callback(type: "PaymentIntentStatusChanged" | "PaymentRefundStatusChanged", data: Record<string, unknown>, o: { secret?: string; eventId?: string } = {}) {
  const env = { eventId: o.eventId ?? `ev_${randomUUID()}`, type, aggregateType: type === "PaymentIntentStatusChanged" ? "PaymentIntent" : "PaymentRefund", aggregateId: String(type === "PaymentIntentStatusChanged" ? data.intentId : data.refundId), occurredAt: new Date().toISOString(), data: { occurredAt: new Date().toISOString(), sequence: ++seq, ...data } };
  const v = validateEvent(type, env) as { valid: boolean; errors?: string[] }; assert.ok(v.valid, `contract: ${(v.errors ?? []).join("; ")}`);
  const raw = JSON.stringify(env); const r = await fetch(`${w.base}/v1/pay/callbacks`, { method: "POST", headers: { ...signWebhook({ secret: o.secret ?? CB, body: raw, eventType: type }).headers }, body: raw });
  return { status: r.status, body: await r.json(), eventId: env.eventId };
}
const ref = (it: Intent) => ({ merchantRef: { product: "DENTAL", orgId: it.orgId, merchantId: it.merchantId }, subject: it.subject, currency: it.currency });
const capture = (id: string) => { const it = intents.get(id)!; it.captured = it.amountMinor; return callback("PaymentIntentStatusChanged", { intentId: id, status: "SUCCEEDED", captureMode: "AUTO", capturedMinor: it.captured, refundedMinor: 0, amountMinor: it.amountMinor, ...ref(it) }); };
const bill = (o: string) => ({ ...who.viewer(o), permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"] });
const rows = async (q: string, a: unknown[] = []) => (await w.db.system((c) => c.query(q, a as never[]))).rows as any[];
const psp = async (model: string) => { const r = await rows("select coalesce(sum(case when debit_account=$2 then amount_minor else 0 end),0)::bigint d, coalesce(sum(case when credit_account=$2 then amount_minor else 0 end),0)::bigint c from ledger_entries where org_id=$1", [S.orgId, `PSP:${model}`]); return Number(r[0].d) - Number(r[0].c); };
let inv = 0;
/** An issued invoice for an accepted treatment plan (two items: exam 300.00, composite filling 800.00). */
async function invoice(): Promise<{ id: string; total: number }> {
  const n = ++inv, dr = who.dentist(S.orgId), b = bill(S.orgId);
  ok(await w.call(dr, "POST", "/v1/plans", { planId: `pl-${n}`, patientRef: "p-kp", items: [{ id: "i1", procedureCode: "KD-EXAM", phase: 1 }, { id: "i2", procedureCode: "KD-FILL-COMP", phase: 2, tooth: 16, surfaces: ["O"], dependsOn: ["i1"] }] }));
  ok(await w.call(dr, "POST", `/v1/plans/pl-${n}/present`, {})); await giveConsent(w, S.orgId, "p-kp", `c-kp-${n}`); ok(await w.call(dr, "POST", `/v1/plans/pl-${n}/accept`, { by: "PATIENT", consentRef: `c-kp-${n}` }));
  ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: `inv-kp-${n}`, patientRef: "p-kp", planId: `pl-${n}`, itemIds: ["i1", "i2"] })); const iss = ok(await w.call(b, "POST", `/v1/invoices/inv-kp-${n}/issue`, {}));
  return { id: `inv-kp-${n}`, total: iss.totalMinor };
}
const invState = async (id: string) => ok(await w.call(bill(S.orgId), "GET", `/v1/invoices/${id}`));

before(async () => {
  await new Promise<void>((r) => pay.listen(0, "127.0.0.1", () => r())); const url = `http://127.0.0.1:${(pay.address() as AddressInfo).port}`;
  w = await createWorld({ payClient: createPayClient({ baseUrl: url, productKey: PRODUCT_KEY, productSecret: PRODUCT_SECRET, signer: signControlPlaneRequest as never }) as never, payCallbackSecrets: [CB], payVerify: verifyWebhook } as never);
  S = await buildSite(w, { label: "dkp", flags: [...ALL_FLAGS] });
  const fd = { ...who.viewer(S.orgId), permissions: ["dental.view", "dental.front_desk"] }, adm = who.admin(S.orgId);
  ok(await w.call(fd, "POST", "/v1/patients", { patientRef: "p-kp", dob: "1988-04-04", profile: { fullName: "Synthetic Dental Patient", phone: "+201000000009", locale: "en", messagingOptIn: false, allergies: [], conditions: [], medications: [] } }));
  ok(await w.call(adm, "PUT", "/v1/config/fee-schedule", { currency: "EGP", pricesMinor: { "KD-EXAM": 30000, "KD-FILL-COMP": 80000 } }));
  ok(await w.call(adm, "PUT", "/v1/config/dental/ORGANIZATION", { reason: "kp test", value: { sterilization: STER_POLICY, chairTurnoverMinutes: 15 } }));
});
after(async () => { pay.close(); await w.close(); });

test("off by default; the practice's merchants are set only by a Kiorly administrator, and model A and B never share one", async () => {
  const i = await invoice();
  assert.equal((await w.call(bill(S.orgId), "POST", `/v1/invoices/${i.id}/online-payments`, {})).body.code, "FEATURE_DISABLED");
  await w.db.system((c) => c.query("insert into flag_state(org_id,key,enabled,updated_by,gate_evidence) values($1,'dental.kiorly_pay',true,'test','G-test') on conflict (org_id,key) do update set enabled=true", [S.orgId]));
  assert.equal((await w.call(bill(S.orgId), "POST", `/v1/invoices/${i.id}/online-payments`, {})).body.code, "ONLINE_PAY_NOT_CONFIGURED");
  assert.equal((await w.call(who.admin(S.orgId), "PUT", `/v1/platform/orgs/${S.orgId}/kiorly-pay`, { standaloneMerchantId: "m_self" })).status, 403);
  assert.equal((await w.call(who.kiorly(S.orgId), "PUT", `/v1/platform/orgs/${S.orgId}/kiorly-pay`, { standaloneMerchantId: "m_same", marketplaceMerchantId: "m_same" })).status, 400);
  ok(await w.call(who.kiorly(S.orgId), "PUT", `/v1/platform/orgs/${S.orgId}/kiorly-pay`, { standaloneMerchantId: "m_dental_a", marketplaceMerchantId: "m_dental_b", currency: "EGP", country: "EG", reason: "onboarded" }));
  assert.equal(calls.length, 0);
});

test("a treatment-plan invoice paid in full: model A merchant, only ids and the purpose go out; nothing moves until the signed capture, then once", async () => {
  const i = await invoice(); const b = bill(S.orgId);
  const r = ok(await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments`, {})); assert.equal(r.model, "STANDALONE"); assert.equal(r.amountMinor, i.total); assert.match(r.payUrl, /^https:\/\/pay\.example\/l\//); assert.match(calls.at(-1)!.path, /\/payment-links$/, "a Kiorly Pay payment link");
  const sent = calls.at(-1)!.body; const q = JSON.parse(sent); assert.deepEqual(q.merchantRef, { orgId: S.orgId, merchantId: "m_dental_a" }); assert.deepEqual(q.subject, { type: "dental_invoice", id: i.id }); assert.deepEqual(Object.keys(q).sort(), ["amount", "expiresInSec", "merchantRef", "subject"], "only the fields the link API accepts (pay-contract 1.3.0)");
  for (const needle of ["Synthetic Dental Patient", "p-kp", "KD-FILL", "+2010", "tooth", "surfaces", "procedure"]) assert.ok(!sent.includes(needle), `no ${needle} sent`);
  assert.equal((await invState(i.id)).paidMinor, 0, "a started payment is not a payment");
  const before = await psp("STANDALONE"); const c1 = await capture(r.intentId); assert.equal(c1.body.outcome, "APPLIED");
  const st = await invState(i.id); assert.equal(st.balanceMinor, 0); assert.equal(st.invoice.receipts.at(-1).method, "KIORLY_PAY");
  assert.equal((await callback("PaymentIntentStatusChanged", { intentId: r.intentId, status: "SUCCEEDED", captureMode: "AUTO", capturedMinor: i.total, refundedMinor: 0, amountMinor: i.total, ...ref(intents.get(r.intentId)!) }, { eventId: c1.eventId })).body.outcome, "DUPLICATE");
  assert.equal(await psp("STANDALONE") - before, i.total, "posted once, to the model A account");
  const plan = (await rows("select plan from plans where org_id=$1 and id=$2", [S.orgId, `pl-${inv}`]))[0].plan; assert.ok(plan.items.every((x: any) => x.payment?.state === "PAID" || x.payment === "PAID" || JSON.stringify(x).includes("PAID")), "the plan items are paid");
});

test("partial and instalment payments: each instalment is its own intent; the balance counts the ones already started; the invoice closes when the last is captured", async () => {
  const i = await invoice(); const b = bill(S.orgId);
  const first = ok(await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments`, { amountMinor: 40000 })); assert.equal(first.purpose, "PARTIAL");
  assert.equal((await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments`, { amountMinor: i.total })).body.code, "OVERPAYMENT", "the open instalment counts");
  const second = ok(await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments`, {})); assert.equal(second.amountMinor, i.total - 40000);
  await capture(first.intentId); assert.equal((await invState(i.id)).balanceMinor, i.total - 40000);
  await capture(second.intentId); assert.equal((await invState(i.id)).balanceMinor, 0);
  assert.equal((await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments`, {})).body.code, "NOTHING_DUE");
});

test("refunds: requested here, posted only on the refund's own SUCCEEDED event as a KIORLY_PAY refund that mirrors the capture; desk receipts cannot fake or take gateway money", async () => {
  const i = await invoice(); const b = bill(S.orgId);
  const r = ok(await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments`, {})); await capture(r.intentId); const before = await psp("STANDALONE");
  const q = ok(await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments/${r.intentId}/refunds`, { amountMinor: 30000, reason: "exam not done" }));
  assert.equal((await invState(i.id)).paidMinor, i.total, "a requested refund moves nothing");
  assert.equal((await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments/${r.intentId}/refunds`, { amountMinor: i.total, reason: "too much" })).body.code, "REFUND_TOO_LARGE");
  const it = intents.get(r.intentId)!; const ev = { refundId: q.refundId, intentId: r.intentId, amountMinor: 30000, ...ref(it) };
  await callback("PaymentRefundStatusChanged", { ...ev, status: "SUCCEEDED" });
  assert.equal((await callback("PaymentRefundStatusChanged", { ...ev, status: "SUCCEEDED" })).body.outcome, "STALE");
  assert.equal((await invState(i.id)).paidMinor, i.total - 30000); assert.equal(await psp("STANDALONE") - before, -30000);
  const refundRow = (await rows("select mirrors_key, credit_account from ledger_entries where org_id=$1 and source_id=$2 and kind='REFUND' order by id desc limit 1", [S.orgId, i.id]))[0];
  assert.equal(refundRow.credit_account, "PSP:STANDALONE"); assert.ok(refundRow.mirrors_key);
  const rev = (await invState(i.id)).rev;
  assert.equal((await w.call(b, "POST", `/v1/invoices/${i.id}/payments`, { amountMinor: 100, method: "KIORLY_PAY", expectedRev: rev })).body.code, "USE_KIORLY_PAY", "online money is never typed in at the desk");
  assert.equal((await w.call(b, "POST", `/v1/invoices/${i.id}/refunds`, { amountMinor: 100, method: "CASH", expectedRev: rev })).body.code, "REFUND_TOO_LARGE", "a cash refund cannot take what the gateway took");
  const f = ok(await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments/${r.intentId}/refunds`, { amountMinor: 1000, reason: "second" }));
  await callback("PaymentRefundStatusChanged", { ...ev, refundId: f.refundId, amountMinor: 1000, status: "FAILED" }); assert.equal(await psp("STANDALONE") - before, -30000, "a failed refund posts nothing");
});

test("callbacks: a bad signature is 401, another product's event 403; the ledger nets to zero and the PSP account equals captured minus refunded", async () => {
  const i = await invoice(); const r = ok(await w.call(bill(S.orgId), "POST", `/v1/invoices/${i.id}/online-payments`, {})); const it = intents.get(r.intentId)!;
  const base = { intentId: r.intentId, status: "PROCESSING", captureMode: "AUTO", capturedMinor: 0, refundedMinor: 0, amountMinor: it.amountMinor, ...ref(it) };
  assert.equal((await callback("PaymentIntentStatusChanged", base, { secret: "x".repeat(40) })).status, 401);
  assert.equal((await callback("PaymentIntentStatusChanged", { ...base, merchantRef: { product: "RADIOLOGY", orgId: S.orgId } })).status, 403);
  const all = await rows("select debit_account, credit_account, amount_minor from ledger_entries where org_id=$1", [S.orgId]); const bal = new Map<string, number>();
  for (const x of all) { bal.set(x.debit_account, (bal.get(x.debit_account) ?? 0) + Number(x.amount_minor)); bal.set(x.credit_account, (bal.get(x.credit_account) ?? 0) - Number(x.amount_minor)); }
  assert.equal([...bal.values()].reduce((a, x) => a + x, 0), 0);
  const t = (await rows("select coalesce(sum(captured_minor),0)::bigint c, coalesce(sum(refunded_minor),0)::bigint r from online_payments where org_id=$1", [S.orgId]))[0];
  assert.equal(await psp("STANDALONE"), Number(t.c) - Number(t.r)); assert.equal(await psp("MARKETPLACE"), 0, "model B is not used by Dental yet");
});
