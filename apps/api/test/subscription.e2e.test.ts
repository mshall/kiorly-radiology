// E33 SaaS subscription on @kiorly/commerce-kernel over Radiology's SUB-01 tables (migration 039). Money invariants: BALANCED (invoice total = subtotal + tax,
// paid amount = the plan price), IDEMPOTENT (a re-run, a replayed callback change nothing; one invoice and one charge per period), CONCURRENT (parallel
// daily passes issue one invoice and call the billing port once per period). Plus: no price = no activation; live payments OFF (mock unless real mode, and
// real mode needs radiology.kiorly_pay); dunning to Lite with data kept; the signed renewal callback; authorisation stays in Radiology.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { MockBillingCharge } from "@kiorly/commerce-kernel";
import type { BillingChargePort, ChargeRequest, ChargeResult } from "@kiorly/commerce-kernel";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

/** Counts every call (no idempotency of its own), so "charged once" is a property of the engine and the store, not of the mock. */
class CountingBilling implements BillingChargePort {
  calls: ChargeRequest[] = []; mode: "succeeded" | "failed" | "pending" = "succeeded";
  async charge(req: ChargeRequest): Promise<ChargeResult> { this.calls.push(req); await new Promise((r) => setTimeout(r, 5)); return { providerRef: `pi_${req.invoiceId}`, status: this.mode }; }
}
const billing = new CountingBilling();
const SAAS = "kiorly-saas-test";
let w: World; let S: Site; let S2: Site; let S3: Site;
const owner = (orgId: string) => ({ ...who.admin(orgId), userId: "owner-1" });
const kiorly = (orgId: string) => who.kiorly(orgId);
const DAY = 86_400_000;
const subRow = async (orgId: string) => (await w.db.system((c) => c.query("select * from org_subscriptions where org_id=$1", [orgId]))).rows[0];
const edition = async (orgId: string) => (await w.db.system((c) => c.query("select edition from organizations where id=$1", [orgId]))).rows[0].edition as string;
const invoices = async (orgId: string) => (await w.db.system((c) => c.query("select * from subscription_invoices where org_id=$1 order by issued_at", [orgId]))).rows;
const sign = (body: string, sig = "good") => ({ "x-kiorly-timestamp": "1", "x-kiorly-signature": sig, body });

before(async () => {
  w = await createWorld(() => ({ billing, saasOrgId: SAAS, payCallbackSecrets: ["s1"], payVerify: (i) => ({ ok: i.signature === "good" }) }));
  S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sub" });
  S2 = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sub2" });
  S3 = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sub3" });
});
after(async () => { await w?.close(); });

test("no plan price: activation is refused (NO_ACTIVE_PRICE) and the centre stays on Lite; only a Kiorly administrator sets prices", async () => {
  const v = await w.app.subscriptionView(owner(S.orgId)); assert.equal(v.edition, "LITE"); assert.equal(v.onFreePlan, true);
  assert.deepEqual(v.plans.map((p: any) => [p.edition, p.rank, p.prices.length]), [["LITE", 0, 0], ["RADIOLOGY_PRO", 1, 0]]);
  await rejectsCode(w.app.subscriptionActivate(owner(S.orgId), { edition: "RADIOLOGY_PRO" }), "NO_ACTIVE_PRICE");
  assert.equal(await edition(S.orgId), "LITE"); assert.equal((await invoices(S.orgId)).length, 0);
  await rejectsCode(w.app.setPlanPrice(owner(S.orgId), { edition: "RADIOLOGY_PRO", marketCode: "EG", interval: "MONTHLY", amountMinor: 150000, currency: "EGP" }), "FORBIDDEN");
  await rejectsCode(w.app.subscriptionActivate(who.reception(S.orgId), { edition: "RADIOLOGY_PRO" }), "FORBIDDEN");
  await rejectsCode(w.app.setPlanPrice(kiorly(S.orgId), { edition: "LITE", marketCode: "EG", interval: "MONTHLY", amountMinor: 1, currency: "EGP" }), "INVALID_INPUT");
  await w.app.setPlanPrice(kiorly(S.orgId), { edition: "RADIOLOGY_PRO", marketCode: "EG", interval: "MONTHLY", amountMinor: 150000, currency: "EGP" });
  await rejectsCode(w.app.subscriptionPaymentMethod(owner(S.orgId), { tokenRef: "4111111111111111", last4: "1111" }), "PAN_NOT_ACCEPTED");
  assert.equal((await subRow(S.orgId)).payment_token_ref, null, "a card number is never stored");
});

test("BALANCED and IDEMPOTENT: activation, then one invoice and one charge per period at the plan price; a re-run changes nothing", async () => {
  await w.app.subscriptionPaymentMethod(owner(S.orgId), { tokenRef: "tok_ok_1", brand: "VISA", last4: "4242", expMonth: 12, expYear: 2030 });
  const a = await w.app.subscriptionActivate(owner(S.orgId), { edition: "RADIOLOGY_PRO", interval: "MONTHLY" });
  assert.deepEqual(a, { activated: true, needsPaymentMethod: false, edition: "RADIOLOGY_PRO" }); assert.equal(await edition(S.orgId), "RADIOLOGY_PRO");
  assert.equal(billing.calls.filter((c) => c.orgId === S.orgId).length, 0, "activation charges nothing; the first charge is at the period end");
  const end = new Date((await subRow(S.orgId)).current_period_end);
  const at = new Date(end.getTime() + 60_000);
  const r1 = await w.app.subscriptionTick(at, { orgIds: [S.orgId] }); assert.equal(r1.renewed, 1); assert.deepEqual(r1.errors, []);
  const r2 = await w.app.subscriptionTick(at, { orgIds: [S.orgId] }); assert.equal(r2.renewed, 0, "idempotent re-run");
  const inv = await invoices(S.orgId); assert.equal(inv.length, 1);
  assert.equal(Number(inv[0].total_minor), Number(inv[0].subtotal_minor) + Number(inv[0].tax_minor), "balanced invoice"); assert.equal(Number(inv[0].subtotal_minor), 150000);
  assert.equal(inv[0].status, "PAID"); assert.equal(inv[0].currency, "EGP");
  const charges = billing.calls.filter((c) => c.orgId === S.orgId); assert.equal(charges.length, 1); assert.equal(charges[0]!.amountMinor, Number(inv[0].total_minor));
  assert.ok(new Date((await subRow(S.orgId)).current_period_end) > end, "the period rolled");
});

test("CONCURRENT: three parallel daily passes at the same period end issue one invoice and call the billing port once", async () => {
  await w.app.setPlanPrice(kiorly(S2.orgId), { edition: "RADIOLOGY_PRO", marketCode: "EG", interval: "ANNUAL", amountMinor: 1_500_000, currency: "EGP" });
  await w.app.subscriptionPaymentMethod(owner(S2.orgId), { tokenRef: "tok_ok_2", last4: "0005" });
  await w.app.subscriptionActivate(owner(S2.orgId), { edition: "RADIOLOGY_PRO", interval: "ANNUAL" });
  const at = new Date(new Date((await subRow(S2.orgId)).current_period_end).getTime() + 60_000);
  const runs = await Promise.all([1, 2, 3].map(() => w.app.subscriptionTick(at, { orgIds: [S2.orgId] })));
  assert.equal(runs.reduce((s, r) => s + r.renewed, 0), 1);
  assert.equal((await invoices(S2.orgId)).length, 1); assert.equal(billing.calls.filter((c) => c.orgId === S2.orgId).length, 1, "charged once");
});

test("signed renewal callback: a pending Kiorly Pay charge is settled only by the signed event; replay, wrong merchant and bad signature change nothing", async () => {
  billing.mode = "pending";
  try {
    await w.app.subscriptionPaymentMethod(owner(S3.orgId), { tokenRef: "tok_ok_3", last4: "1234" });
    await w.app.subscriptionActivate(owner(S3.orgId), { edition: "RADIOLOGY_PRO" });
    const end = new Date((await subRow(S3.orgId)).current_period_end);
    await w.app.subscriptionTick(new Date(end.getTime() + 60_000), { orgIds: [S3.orgId] });
    const [inv] = await invoices(S3.orgId); assert.equal(inv.status, "ISSUED"); assert.equal(new Date((await subRow(S3.orgId)).current_period_end).getTime(), end.getTime(), "pending: no roll");
    const ev = (status: string, eventId: string, merchant = SAAS) => JSON.stringify({ eventId, type: "PaymentIntentStatusChanged", data: { intentId: inv.provider_ref, status, sequence: 2, merchantRef: { product: "RADIOLOGY", orgId: merchant }, subject: { type: "radiology_subscription_invoice", id: inv.id } } });
    const send = (body: string, sig = "good") => w.app.payCallback(body, sign(body, sig) as never);
    await rejectsCode(send(ev("SUCCEEDED", "e0"), "bad"), "UNAUTHENTICATED");
    await rejectsCode(send(ev("SUCCEEDED", "e0", S3.orgId)), "FORBIDDEN");
    assert.equal((await invoices(S3.orgId))[0].status, "ISSUED");
    assert.deepEqual(await send(ev("SUCCEEDED", "e1")), { outcome: "APPLIED", eventId: "e1" });
    assert.deepEqual(await send(ev("SUCCEEDED", "e1")), { outcome: "DUPLICATE", eventId: "e1" });
    assert.deepEqual(await send(ev("FAILED", "e2")), { outcome: "APPLIED", eventId: "e2" }, "a late FAILED after the payment is a no-op");
    assert.equal((await invoices(S3.orgId))[0].status, "PAID"); assert.equal((await subRow(S3.orgId)).status, "ACTIVE");
    assert.ok(new Date((await subRow(S3.orgId)).current_period_end) > end, "rolled by the signed event");
    const ledger = (await w.db.system((c) => c.query("select count(*)::int n from ledger_entries where org_id=$1", [S3.orgId]))).rows[0].n; assert.equal(ledger, 0, "never the centre's ledger");
  } finally { billing.mode = "succeeded"; }
});

test("dunning: a declined renewal goes PAST_DUE and, after the policy's days, down to Lite with the previous edition kept and data retained", async () => {
  const S4 = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sub4" });
  billing.mode = "failed";
  try {
    await w.app.subscriptionPaymentMethod(owner(S4.orgId), { tokenRef: "tok_4", last4: "9999" });
    await w.app.subscriptionActivate(owner(S4.orgId), { edition: "RADIOLOGY_PRO" });
    const end = new Date((await subRow(S4.orgId)).current_period_end).getTime();
    const r = await w.app.subscriptionTick(new Date(end + 60_000), { orgIds: [S4.orgId] }); assert.equal(r.failed, 1);
    assert.equal((await subRow(S4.orgId)).status, "PAST_DUE"); assert.equal(await edition(S4.orgId), "RADIOLOGY_PRO");
    const d = await w.app.subscriptionTick(new Date(end + 16 * DAY), { orgIds: [S4.orgId] }); assert.equal(d.downgraded, 1);
    assert.equal(await edition(S4.orgId), "LITE"); const s = await subRow(S4.orgId); assert.equal(s.previous_edition, "RADIOLOGY_PRO"); assert.ok(s.lite_read_only_grace_until);
    assert.equal((await w.app.subscriptionTick(new Date(end + 17 * DAY), { orgIds: [S4.orgId] })).downgraded, 0, "idempotent downgrade");
    const v = await w.app.subscriptionView(owner(S4.orgId)); assert.equal(v.canReactivate, true); assert.equal(v.edition, "LITE");
  } finally { billing.mode = "succeeded"; }
});

test("live payments OFF: without real mode the kernel's mock answers; real mode with radiology.kiorly_pay off charges nothing and withdraws the invoice", async () => {
  const { subscriptionApi } = await import("../src/subscription.ts");
  const S5 = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sub5" });
  let paid = 0;
  const charge = async () => { paid++; return { id: "pi_live", status: "PROCESSING" }; };
  const mockApi = subscriptionApi({ db: w.db, now: w.now, billingMode: () => undefined, chargeSavedMethod: charge });
  await w.app.subscriptionPaymentMethod(owner(S5.orgId), { tokenRef: "tok_5", last4: "5555" });
  await w.app.subscriptionActivate(owner(S5.orgId), { edition: "RADIOLOGY_PRO" });
  const end = new Date((await subRow(S5.orgId)).current_period_end).getTime();
  const realApi = subscriptionApi({ db: w.db, now: w.now, billingMode: () => "real", chargeSavedMethod: charge });
  const r = await realApi.subscriptionTick(new Date(end + 60_000), { orgIds: [S5.orgId] });
  assert.equal(r.errors.length, 1, "refused: radiology.kiorly_pay is off"); assert.equal(paid, 0); assert.equal((await invoices(S5.orgId)).length, 0, "invoice withdrawn so the next pass retries");
  const m = await mockApi.subscriptionTick(new Date(end + 60_000), { orgIds: [S5.orgId] });
  assert.equal(m.renewed, 1); assert.equal(paid, 0, "the mock never reaches Kiorly Pay"); assert.equal((await invoices(S5.orgId))[0].provider_ref.startsWith("mock_"), true);
  assert.ok(new MockBillingCharge());
});

test("real mode, radiology.kiorly_pay on, renewals not configured: a configuration error (kernel 0.1.1 isConfigError), never pending; the invoice is withdrawn and the event recorded", async () => {
  const { subscriptionApi } = await import("../src/subscription.ts");
  const S6 = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sub6" });
  const FLAGS = ["radiology.enabled", "radiology.kiorly_pay"];
  await w.app.setConfig(who.kiorly(S6.orgId), "flags", { enabled: FLAGS, gateEvidence: Object.fromEntries(FLAGS.map((f) => [f, "TEST-GATE"])) }, "enable");
  await w.app.subscriptionPaymentMethod(owner(S6.orgId), { tokenRef: "tok_6", last4: "6666" });
  await w.app.subscriptionActivate(owner(S6.orgId), { edition: "RADIOLOGY_PRO" });
  const end = new Date((await subRow(S6.orgId)).current_period_end).getTime();
  const api = subscriptionApi({ db: w.db, now: w.now, billingMode: () => "real", chargeSavedMethod: null });
  const r = await api.subscriptionTick(new Date(end + 60_000), { orgIds: [S6.orgId] });
  assert.equal(r.errors.length, 1); assert.equal((await invoices(S6.orgId)).length, 0, "withdrawn, not left pending");
  const ev = (await w.db.system((c) => c.query("select type from subscription_events where org_id=$1 order by id", [S6.orgId]))).rows.map((x) => x.type);
  assert.ok(ev.includes("renewal_charge_error")); assert.ok(!ev.includes("renewal_pending"));
});
