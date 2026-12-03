// WS5 Kiorly Pay for Kiorly Dental, patient side (Kiorex patient app), end to end over HTTP. Patient tokens (role PATIENT, scoped by patientRef) reach only
// /v1/me/ routes. They cover: the patient's open invoices with their instalments, starting a payment that answers with the Kiorly Pay CheckoutAction,
// payment status and refund status. The flag dental.kiorly_pay is off by default. The real @kiorex/pay-contract 1.3.0 client, signed with
// signControlPlaneRequest, talks to a stand-in of the WS2 product API that checks the product-key HMAC and the Idempotency-Key. Callbacks are signed and
// validated against the published contract events. Synthetic data only.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { signControlPlaneRequest, signWebhook, validateEvent, verifyControlPlaneRequest, verifyWebhook } from "@kiorex/contracts";
import { createPayClient } from "@kiorex/pay-contract/client";
import { ALL_FLAGS, STER_POLICY, buildSite, createWorld, giveConsent, ok, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";
import type { Principal } from "../src/auth.ts";

const PRODUCT_KEY = "kiorly-dental", PRODUCT_SECRET = "synthetic-dental-product-secret-0123", CB = "synthetic-dental-callback-secret-0123456789";
type Intent = { id: string; orgId: string; merchantId: string; subject: { type: string; id: string }; amountMinor: number; currency: string; captured: number };
const intents = new Map<string, Intent>(); const byKey = new Map<string, unknown>(); const calls: { path: string; body: string }[] = [];
const pay = createServer((req, res) => {
  let body = ""; req.on("data", (x) => (body += x)); req.on("end", () => {
    const send = (s: number, o: unknown) => { res.statusCode = s; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
    if (!verifyControlPlaneRequest({ secret: PRODUCT_SECRET, method: req.method!, path: req.url!, body, headers: req.headers as never }).ok || req.headers["x-kiorex-product-key"] !== PRODUCT_KEY) return send(401, { code: "UNKNOWN_PRODUCT_KEY" });
    const key = req.headers["idempotency-key"] as string; if (!key) return send(400, { code: "IDEMPOTENCY_KEY_REQUIRED" });
    if (byKey.has(`${req.url}|${key}`)) return send(201, byKey.get(`${req.url}|${key}`));
    calls.push({ path: req.url!, body });
    const b = JSON.parse(body); let m: RegExpMatchArray | null;
    if (req.url === "/api/v1/kiorly-pay/v1/payment-intents") { // with `method` the platform confirms at once and answers with the checkout action
      const id = `pay_${randomUUID().slice(0, 8)}`; intents.set(id, { id, orgId: b.merchantRef.orgId, merchantId: b.merchantRef.merchantId, subject: b.subject, amountMinor: b.amount.amountMinor, currency: b.amount.currency, captured: 0 });
      const nextAction = b.method === "wallet" ? { type: "qr", kind: "PROVIDER", content: `wallet://pay/${id}` } : b.method === "bnpl" ? { type: "redirect" } /* malformed on purpose */ : { type: "redirect", url: `https://pay.example/checkout/${id}` };
      const out = { id, status: "REQUIRES_ACTION", amount: b.amount, refundedMinor: 0, captureMode: "AUTO", subject: b.subject, method: b.method, nextAction, createdAt: new Date().toISOString() };
      byKey.set(`${req.url}|${key}`, out); return send(201, out);
    }
    if ((m = req.url!.match(/\/payment-intents\/([^/]+)\/refunds$/))) { const out = { id: `rf_${randomUUID().slice(0, 8)}`, paymentId: m[1], amountMinor: b.amountMinor, status: "REQUESTED" }; byKey.set(`${req.url}|${key}`, out); return send(201, out); }
    send(404, { code: "PAYMENT_NOT_FOUND" });
  });
});
let w: World; let S: Site; let seq = 10;
async function callback(type: "PaymentIntentStatusChanged" | "PaymentRefundStatusChanged", data: Record<string, unknown>) {
  const env = { eventId: `ev_${randomUUID()}`, type, aggregateType: type === "PaymentIntentStatusChanged" ? "PaymentIntent" : "PaymentRefund", aggregateId: String(type === "PaymentIntentStatusChanged" ? data.intentId : data.refundId), occurredAt: new Date().toISOString(), data: { occurredAt: new Date().toISOString(), sequence: ++seq, ...data } };
  const v = validateEvent(type, env) as { valid: boolean; errors?: string[] }; assert.ok(v.valid, `contract: ${(v.errors ?? []).join("; ")}`);
  const raw = JSON.stringify(env); const r = await fetch(`${w.base}/v1/pay/callbacks`, { method: "POST", headers: { ...signWebhook({ secret: CB, body: raw, eventType: type }).headers }, body: raw });
  return { status: r.status, body: await r.json() };
}
const ref = (it: Intent) => ({ merchantRef: { product: "DENTAL", orgId: it.orgId, merchantId: it.merchantId }, subject: it.subject, currency: it.currency });
const capture = (id: string) => { const it = intents.get(id)!; it.captured = it.amountMinor; return callback("PaymentIntentStatusChanged", { intentId: id, status: "SUCCEEDED", captureMode: "AUTO", capturedMinor: it.captured, refundedMinor: 0, amountMinor: it.amountMinor, ...ref(it) }); };
const bill = (o: string) => ({ ...who.viewer(o), permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"] });
const patient = (o: string, patientRef: string | undefined, userId = `passport-${patientRef}`): Principal => ({ userId, orgId: o, role: "PATIENT", permissions: [], ...(patientRef ? { patientRef } : {}) });
const flag = (on: boolean) => w.db.system((c) => c.query("insert into flag_state(org_id,key,enabled,updated_by,gate_evidence) values($1,'dental.kiorly_pay',$2,'test','G-test') on conflict (org_id,key) do update set enabled=$2", [S.orgId, on]));
let inv = 0;
/** An issued invoice for an accepted treatment plan of `patientRef` (exam 300.00, composite filling 800.00). */
async function invoice(patientRef: string): Promise<{ id: string; total: number; planId: string }> {
  const n = ++inv, dr = who.dentist(S.orgId), b = bill(S.orgId);
  ok(await w.call(dr, "POST", "/v1/plans", { planId: `pl-pp${n}`, patientRef, items: [{ id: "i1", procedureCode: "KD-EXAM", phase: 1 }, { id: "i2", procedureCode: "KD-FILL-COMP", phase: 2, tooth: 16, surfaces: ["O"], dependsOn: ["i1"] }] }));
  ok(await w.call(dr, "POST", `/v1/plans/pl-pp${n}/present`, {})); await giveConsent(w, S.orgId, patientRef, `c-pp-${n}`); ok(await w.call(dr, "POST", `/v1/plans/pl-pp${n}/accept`, { by: "PATIENT", consentRef: `c-pp-${n}` }));
  ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: `inv-pp-${n}`, patientRef, planId: `pl-pp${n}`, itemIds: ["i1", "i2"] })); const iss = ok(await w.call(b, "POST", `/v1/invoices/inv-pp-${n}/issue`, {}));
  return { id: `inv-pp-${n}`, total: iss.totalMinor, planId: `pl-pp${n}` };
}
const invState = async (id: string) => ok(await w.call(bill(S.orgId), "GET", `/v1/invoices/${id}`));
let A: Principal, B: Principal;

before(async () => {
  await new Promise<void>((r) => pay.listen(0, "127.0.0.1", () => r())); const url = `http://127.0.0.1:${(pay.address() as AddressInfo).port}`;
  w = await createWorld({ payClient: createPayClient({ baseUrl: url, productKey: PRODUCT_KEY, productSecret: PRODUCT_SECRET, signer: signControlPlaneRequest as never }) as never, payCallbackSecrets: [CB], payVerify: verifyWebhook } as never);
  S = await buildSite(w, { label: "dkpp", flags: [...ALL_FLAGS] });
  const fd = { ...who.viewer(S.orgId), permissions: ["dental.view", "dental.front_desk"] }, adm = who.admin(S.orgId);
  for (const [ref, name] of [["p-a", "Synthetic Patient Alpha"], ["p-b", "Synthetic Patient Beta"]]) ok(await w.call(fd, "POST", "/v1/patients", { patientRef: ref, dob: "1988-04-04", profile: { fullName: name, phone: "+201000000077", locale: "en", messagingOptIn: false, allergies: [], conditions: [], medications: [] } }));
  ok(await w.call(adm, "PUT", "/v1/config/fee-schedule", { currency: "EGP", pricesMinor: { "KD-EXAM": 30000, "KD-FILL-COMP": 80000 } }));
  ok(await w.call(adm, "PUT", "/v1/config/dental/ORGANIZATION", { reason: "kp patient test", value: { sterilization: STER_POLICY, chairTurnoverMinutes: 15 } }));
  A = patient(S.orgId, "p-a"); B = patient(S.orgId, "p-b");
});
after(async () => { pay.close(); await w.close(); });

test("off by default: the patient's invoice list and payment start answer FEATURE_DISABLED and nothing reaches Kiorly Pay; status reads answer (empty)", async () => {
  const i = await invoice("p-a");
  assert.deepEqual([(await w.call(A, "GET", "/v1/me/invoices")).status, (await w.call(A, "GET", "/v1/me/invoices")).body.code], [403, "FEATURE_DISABLED"]);
  assert.equal((await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, { method: "card" })).body.code, "FEATURE_DISABLED");
  assert.deepEqual(ok(await w.call(A, "GET", "/v1/me/payments")), { payments: [] }); assert.deepEqual(ok(await w.call(A, "GET", "/v1/me/refunds")), { refunds: [] });
  assert.equal(calls.length, 0);
});

test("scoping: a patient token reaches only /v1/me/ routes; staff tokens cannot use the patient routes; a patient token without patientRef is refused", async () => {
  const i = await invoice("p-a");
  for (const [m, p] of [["GET", `/v1/invoices/${i.id}`], ["GET", "/v1/patients/p-a"], ["GET", `/v1/invoices/${i.id}/online-payments`], ["POST", `/v1/invoices/${i.id}/online-payments`], ["GET", "/v1/audit"]] as const) {
    const r = await w.call(A, m, p, m === "GET" ? undefined : {}); assert.equal(r.status, 403, `${m} ${p}`); assert.equal(r.body.code, "FORBIDDEN");
  }
  assert.equal((await w.call(bill(S.orgId), "GET", "/v1/me/invoices")).status, 403, "billing staff are not a patient");
  assert.equal((await w.call(who.kiorly(S.orgId), "GET", "/v1/me/payments")).status, 403);
  assert.equal((await w.call(patient(S.orgId, undefined, "passport-x"), "GET", "/v1/me/payments")).status, 403);
  // a patient token that also carries staff permissions gets nothing from them
  assert.equal((await w.call({ ...A, permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"] }, "GET", "/v1/me/invoices").then((r) => r.body.code)), "FEATURE_DISABLED");
  assert.equal((await w.call({ ...A, permissions: ["dental.billing.view"] }, "GET", `/v1/invoices/${i.id}`)).status, 403);
});

test("start: the patient pays their own invoice with a chosen method and gets the CheckoutAction; only ids and the purpose go out; nothing moves before the signed capture; a retry is the same payment", async () => {
  await flag(true);
  ok(await w.call(who.kiorly(S.orgId), "PUT", `/v1/platform/orgs/${S.orgId}/kiorly-pay`, { standaloneMerchantId: "m_dental_a", currency: "EGP", country: "EG", reason: "onboarded" }));
  const i = await invoice("p-a"); const other = await invoice("p-b");
  const list = ok(await w.call(A, "GET", "/v1/me/invoices")).invoices as any[];
  assert.ok(list.every((x) => !String(x.invoiceId).includes(other.id)), "another patient's invoice is never listed");
  const mine = list.find((x) => x.invoiceId === i.id); assert.deepEqual({ ...mine, issuedAt: typeof mine.issuedAt, number: typeof mine.number }, { invoiceId: i.id, number: "string", planId: i.planId, currency: "EGP", issuedAt: "string", totalMinor: i.total, paidMinor: 0, balanceMinor: i.total, startedMinor: 0, payableMinor: i.total, instalments: [] });
  assert.equal((await w.call(A, "POST", `/v1/me/invoices/${other.id}/payments`, { method: "card" })).status, 404, "another patient's invoice does not exist for this patient");
  for (const [body, code] of [[{ method: "pos" }, "METHOD_NOT_ALLOWED"], [{}, "METHOD_NOT_ALLOWED"], [{ method: "card", channel: "kiosk" }, "BAD_REQUEST"], [{ method: "card", returnUrl: "http://x.example" }, "BAD_REQUEST"], [{ method: "card", amountMinor: 0 }, "BAD_REQUEST"]] as const)
    assert.equal((await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, body)).body.code, code, JSON.stringify(body));
  assert.equal((await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, { method: "card" }, { noKey: true })).body.code, "IDEMPOTENCY_KEY_REQUIRED");
  const before = calls.length;
  const r = ok(await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, { method: "card", channel: "ios", returnUrl: "https://app.kiorex.example/pay/done" }, { key: "pat-start-1" }));
  assert.equal(r.invoiceId, i.id); assert.equal(r.purpose, "FULL"); assert.equal(r.amountMinor, i.total); assert.equal(r.currency, "EGP"); assert.equal(r.status, "REQUIRES_ACTION");
  assert.deepEqual(r.nextAction, { type: "redirect", url: `https://pay.example/checkout/${r.intentId}` });
  assert.equal(calls.length, before + 1); const sent = JSON.parse(calls.at(-1)!.body); assert.match(calls.at(-1)!.path, /\/payment-intents$/);
  assert.deepEqual({ merchantRef: sent.merchantRef, subject: sent.subject, method: sent.method, channel: sent.channel, metadata: sent.metadata, captureMode: sent.captureMode }, { merchantRef: { orgId: S.orgId, merchantId: "m_dental_a" }, subject: { type: "dental_invoice", id: i.id }, method: "card", channel: "ios", metadata: { purpose: "FULL" }, captureMode: "AUTO" });
  for (const needle of ["Synthetic Patient", "p-a", "KD-EXAM", "KD-FILL", "tooth", "surfaces", "passport-"]) assert.ok(!calls.at(-1)!.body.includes(needle), `no ${needle} sent to the gateway`);
  const again = ok(await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, { method: "card", channel: "ios", returnUrl: "https://app.kiorex.example/pay/done" }, { key: "pat-start-1" }));
  assert.deepEqual(again, r, "same Idempotency-Key, same answer"); assert.equal(calls.length, before + 1, "and no second gateway call");
  assert.equal((await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, { method: "card" })).body.code, "NOTHING_DUE", "the started payment counts");
  assert.equal((await invState(i.id)).balanceMinor, i.total, "a checkout action is not a payment");
  const st = ok(await w.call(A, "GET", `/v1/me/payments/${r.intentId}`)); assert.equal(st.status, "REQUIRES_ACTION"); assert.equal(st.payUrl, `https://pay.example/checkout/${r.intentId}`);
  await capture(r.intentId);
  const done = ok(await w.call(A, "GET", `/v1/me/payments/${r.intentId}`)); assert.deepEqual([done.status, done.capturedMinor, done.invoiceId], ["SUCCEEDED", i.total, i.id]);
  assert.equal((await invState(i.id)).balanceMinor, 0); assert.equal((await invState(i.id)).invoice.receipts.at(-1).method, "KIORLY_PAY");
  assert.ok(!(ok(await w.call(A, "GET", "/v1/me/invoices")).invoices as any[]).some((x) => x.invoiceId === i.id), "a paid invoice is no longer open");
  assert.equal((await w.call(B, "GET", `/v1/me/payments/${r.intentId}`)).status, 404, "another patient's payment does not exist for this patient");
  assert.deepEqual((ok(await w.call(B, "GET", "/v1/me/payments")).payments as any[]).map((x) => x.intentId), []);
});

test("instalments: the patient pays part of a treatment-plan invoice, sees what is started and payable, then pays the rest with another method", async () => {
  const i = await invoice("p-a");
  const first = ok(await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, { method: "card", amountMinor: 40000 })); assert.equal(first.purpose, "PARTIAL");
  let mine = (ok(await w.call(A, "GET", "/v1/me/invoices")).invoices as any[]).find((x) => x.invoiceId === i.id);
  assert.deepEqual([mine.balanceMinor, mine.startedMinor, mine.payableMinor, mine.instalments.length, mine.instalments[0].status], [i.total, 40000, i.total - 40000, 1, "REQUIRES_ACTION"]);
  assert.equal((await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, { method: "card", amountMinor: i.total })).body.code, "OVERPAYMENT");
  await capture(first.intentId);
  mine = (ok(await w.call(A, "GET", "/v1/me/invoices")).invoices as any[]).find((x) => x.invoiceId === i.id);
  assert.deepEqual([mine.paidMinor, mine.balanceMinor, mine.startedMinor, mine.payableMinor, mine.instalments[0].status], [40000, i.total - 40000, 0, i.total - 40000, "SUCCEEDED"]);
  const rest = ok(await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, { method: "wallet", channel: "android" }));
  assert.equal(rest.amountMinor, i.total - 40000); assert.equal(rest.purpose, "FULL", "what is left, in one payment"); assert.deepEqual(rest.nextAction, { type: "qr", kind: "PROVIDER", content: `wallet://pay/${rest.intentId}` });
  assert.equal((await w.call(A, "GET", `/v1/me/payments/${rest.intentId}`)).body.payUrl, null, "only a redirect has a pay URL");
  await capture(rest.intentId); assert.equal((await invState(i.id)).balanceMinor, 0);
  assert.ok(!(ok(await w.call(A, "GET", "/v1/me/invoices")).invoices as any[]).some((x) => x.invoiceId === i.id));
});

test("a checkout action the app could not render is not passed on (the app polls the status); the payment is still recorded", async () => {
  const i = await invoice("p-a");
  const r = ok(await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, { method: "bnpl" })); assert.equal(r.nextAction, null); assert.match(r.intentId, /^pay_/);
  assert.equal(ok(await w.call(A, "GET", `/v1/me/payments/${r.intentId}`)).status, "REQUIRES_ACTION");
});

test("refund status: a refund the practice requests shows as REQUESTED, then SUCCEEDED from the refund's own signed event; with the flag off, status stays readable", async () => {
  const i = await invoice("p-a");
  const r = ok(await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, { method: "card" })); await capture(r.intentId);
  assert.equal((await w.call(A, "POST", `/v1/invoices/${i.id}/online-payments/${r.intentId}/refunds`, { amountMinor: 1000, reason: "x" })).status, 403, "a patient cannot refund themselves");
  const q = ok(await w.call(bill(S.orgId), "POST", `/v1/invoices/${i.id}/online-payments/${r.intentId}/refunds`, { amountMinor: 30000, reason: "exam not done" }));
  const mine = () => w.call(A, "GET", "/v1/me/refunds").then((x) => (ok(x).refunds as any[]).find((f) => f.refundId === q.refundId));
  assert.deepEqual({ ...(await mine()), createdAt: "-" }, { refundId: q.refundId, amountMinor: 30000, status: "REQUESTED", createdAt: "-", intentId: r.intentId, invoiceId: i.id, currency: "EGP" });
  await callback("PaymentRefundStatusChanged", { refundId: q.refundId, intentId: r.intentId, amountMinor: 30000, status: "SUCCEEDED", ...ref(intents.get(r.intentId)!) });
  assert.equal((await mine()).status, "SUCCEEDED");
  const p = ok(await w.call(A, "GET", `/v1/me/payments/${r.intentId}`)); assert.equal(p.refundedMinor, 30000); assert.equal(p.refunds[0].status, "SUCCEEDED");
  assert.ok(!(ok(await w.call(B, "GET", "/v1/me/refunds")).refunds as any[]).some((f) => f.refundId === q.refundId), "another patient never sees it");
  const open = (ok(await w.call(A, "GET", "/v1/me/invoices")).invoices as any[]).find((x) => x.invoiceId === i.id); assert.equal(open.balanceMinor, 30000, "the refunded amount is due again");
  await flag(false);
  assert.equal((await w.call(A, "GET", "/v1/me/invoices")).body.code, "FEATURE_DISABLED");
  assert.equal((await w.call(A, "POST", `/v1/me/invoices/${i.id}/payments`, { method: "card" })).body.code, "FEATURE_DISABLED");
  assert.equal(ok(await w.call(A, "GET", `/v1/me/payments/${r.intentId}`)).refunds[0].status, "SUCCEEDED", "payments already made stay readable");
  assert.ok((ok(await w.call(A, "GET", "/v1/me/refunds")).refunds as any[]).some((f) => f.refundId === q.refundId));
});

test("service plane for the Kiorex dental-care proxy: the platform's credential acts only for a linked, unrevoked account and gets the same answers as /v1/me; staff and unlinked accounts are refused", async () => {
  await flag(true);
  const svc = { userId: "kiorex-platform", orgId: S.orgId, role: "SERVICE" as const, permissions: ["dental.patient_service"] };
  const as = (patientRef: string, kiorexUserRef: string) => ({ patientRef, kiorexUserRef });
  const i = await invoice("p-a"); const other = await invoice("p-b");
  // patient_app (counsel sign-off) gates the service plane, as for /v1/service/patient-home
  assert.equal((await w.call(svc, "POST", "/v1/service/pay/invoices", as("p-a", "kx-a"))).body.code, "FEATURE_DISABLED");
  ok(await w.call(who.kiorly(S.orgId), "PUT", `/v1/admin/organizations/${S.orgId}/flags`, { flags: { "dental.patient_app": true }, gateEvidence: { "dental.patient_app": "COUNSEL-REF" } }));
  assert.equal((await w.call(svc, "POST", "/v1/service/pay/invoices", as("p-a", "kx-a"))).body.code, "NOT_LINKED");
  const fd = { ...who.viewer(S.orgId), permissions: ["dental.view", "dental.front_desk"] };
  const code = ok(await w.call(fd, "POST", "/v1/patients/p-a/link-code", {})).code; ok(await w.call(svc, "POST", "/v1/service/link/redeem", { code, kiorexUserRef: "kx-a" }));
  const list = ok(await w.call(svc, "POST", "/v1/service/pay/invoices", as("p-a", "kx-a"))).invoices as any[];
  assert.deepEqual(list.map((x) => x.invoiceId).sort(), (ok(await w.call(A, "GET", "/v1/me/invoices")).invoices as any[]).map((x) => x.invoiceId).sort(), "same answer as the patient's own route");
  assert.ok(list.some((x) => x.invoiceId === i.id) && !list.some((x) => x.invoiceId === other.id));
  assert.equal((await w.call(svc, "POST", "/v1/service/pay/invoices", as("p-b", "kx-a"))).body.code, "NOT_LINKED", "the linked account cannot be pointed at another patient");
  assert.equal((await w.call(svc, "POST", `/v1/service/pay/invoices/${other.id}/payments`, { ...as("p-a", "kx-a"), method: "card" })).status, 404);
  const r = ok(await w.call(svc, "POST", `/v1/service/pay/invoices/${i.id}/payments`, { ...as("p-a", "kx-a"), method: "card", channel: "android", amountMinor: 50000 }, { key: "svc-start-1" }));
  assert.deepEqual([r.purpose, r.amountMinor, r.nextAction.type], ["PARTIAL", 50000, "redirect"]); const n = calls.length;
  assert.deepEqual(ok(await w.call(svc, "POST", `/v1/service/pay/invoices/${i.id}/payments`, { ...as("p-a", "kx-a"), method: "card", channel: "android", amountMinor: 50000 }, { key: "svc-start-1" })), r, "same key, same answer"); assert.equal(calls.length, n);
  for (const needle of ["kx-a", "p-a", "kiorex-platform"]) assert.ok(!calls.at(-1)!.body.includes(needle), `no ${needle} sent to the gateway`);
  assert.equal((await w.db.system((c) => c.query("select created_by from online_payments where intent_id=$1", [r.intentId]))).rows[0].created_by, "kiorex-user:kx-a", "recorded as started by the linked Kiorex user");
  await capture(r.intentId);
  const one = ok(await w.call(svc, "POST", `/v1/service/pay/payments/${r.intentId}`, as("p-a", "kx-a"))); assert.deepEqual([one.status, one.capturedMinor], ["SUCCEEDED", 50000]);
  assert.ok((ok(await w.call(svc, "POST", "/v1/service/pay/payments", as("p-a", "kx-a"))).payments as any[]).some((x) => x.intentId === r.intentId));
  assert.ok(Array.isArray(ok(await w.call(svc, "POST", "/v1/service/pay/refunds", as("p-a", "kx-a"))).refunds));
  // a staff member (even billing) cannot use the service plane; a patient token cannot either
  for (const t of [bill(S.orgId), { ...who.admin(S.orgId) }, A]) assert.equal((await w.call(t, "POST", "/v1/service/pay/invoices", as("p-a", "kx-a"))).status, 403);
  // after the patient unlinks, the platform can no longer act for them
  ok(await w.call(svc, "POST", "/v1/service/link/revoke", as("p-a", "kx-a")));
  assert.equal((await w.call(svc, "POST", `/v1/service/pay/payments/${r.intentId}`, as("p-a", "kx-a"))).body.code, "NOT_LINKED");
});
