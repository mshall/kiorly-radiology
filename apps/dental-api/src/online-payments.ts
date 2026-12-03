import { DomainError, FINAL_INTENT, merchantFor, receivePayCallback, recordIntent } from "@kiorly/vertical-framework";
import type { OnlinePayOrgConfig, OperatingModel, PayClientPort } from "@kiorly/vertical-framework";
import { balance } from "@kiorly/dental-domain";
import type { Invoice } from "@kiorly/dental-domain";
import { audit } from "./db.ts";
import { ident } from "./core.ts";
import type { Ctx, Deps, Op, Rec } from "./core.ts";
import { applyReceipt } from "./money.ts";

/**
 * Kiorly Pay online payments for Kiorly Dental (WS5, mandate 18, 32, 33), behind the launch-locked flag dental.kiorly_pay (off).
 *  - An issued invoice (from a treatment plan or not) is paid online in full, in part, or in instalments: each payment is its own Kiorly Pay intent on the
 *    invoice, never more than the balance left after the intents already open.
 *  - Model A (STANDALONE, the practice's own merchant, no Kiorex commission). Model B (MARKETPLACE) is kept apart in the configuration and the ledger
 *    (PSP:MARKETPLACE) but is not offered yet: Kiorly Dental takes no Kiorex bookings today, so no invoice qualifies.
 *  - Receipts, plan items and the ledger move ONLY on the platform's signed callback (vertical-framework receivePayCallback), through the same receipt path the
 *    billing desk uses (applyReceipt), with method KIORLY_PAY and the ledger account PSP:<model>. Refunds post when the refund's own event says SUCCEEDED.
 *  - Nothing clinical leaves: the subject is the invoice id; metadata carries only the purpose.
 */
export const KIORLY_PAY_FLAG = "dental.kiorly_pay";
export const PRODUCT_CODE = "DENTAL";
const BILL = ["dental.billing.manage"];
const fail = (code: string, message: string) => new DomainError(code, message);
const payError = (e: unknown): never => {
  const s = (e as { status?: number; body?: { code?: string } }); if (typeof s?.status === "number" && s.status < 500 && s.body?.code) throw new DomainError(`PAY_${s.body.code}`, `Kiorly Pay refused the request (${s.body.code})`);
  throw new DomainError("PAY_UNAVAILABLE", "Kiorly Pay could not be reached; nothing was charged");
};
const settings = async (x: { c: Ctx["c"]; orgId: string }): Promise<OnlinePayOrgConfig> => (await x.c.query("select value from config where org_id=$1 and key='kiorly_pay' and layer='ORGANIZATION' order by version desc limit 1", [x.orgId])).rows[0]?.value ?? {};

export function onlinePaymentsApi(d: Deps & { payClient?: PayClientPort | null; payCallbackSecrets?: string[]; payVerify?: import("@kiorly/vertical-framework").CallbackVerifier }, op: Op) {
  const client = () => { if (!d.payClient) throw new DomainError("PAY_NOT_CONFIGURED", "online payment is not configured for this deployment"); return d.payClient; };
  const gate = (x: Ctx) => { if (!x.flags.has(KIORLY_PAY_FLAG)) throw new DomainError("FEATURE_DISABLED", `${KIORLY_PAY_FLAG} is off for this practice`); };

  /** The practice's two merchants (model A and model B), set by a Kiorly administrator only (a practice never points its money elsewhere). */
  const setMerchants = op({ name: "set-kiorly-pay-merchants", perm: ["@KIORLY_ADMIN"], write: true, admin: true, entity: "kiorly-pay", org: (i: Rec) => ident(i.orgId, "orgId") }, async (x, i: Rec) => {
    const id = (v: unknown) => v === undefined || (typeof v === "string" && /^[A-Za-z0-9_.:-]{1,120}$/.test(v));
    if (!id(i.standaloneMerchantId) || !id(i.marketplaceMerchantId)) throw new DomainError("BAD_REQUEST", "merchant ids are 1 to 120 safe characters");
    if (i.standaloneMerchantId && i.standaloneMerchantId === i.marketplaceMerchantId) throw new DomainError("BAD_REQUEST", "model A and model B use different merchants");
    if (i.currency !== undefined && !/^[A-Z]{3}$/.test(String(i.currency))) throw new DomainError("BAD_REQUEST", "currency is an ISO 4217 code");
    if (i.country !== undefined && !/^[A-Z]{2}$/.test(String(i.country))) throw new DomainError("BAD_REQUEST", "country is an ISO 3166-1 alpha-2 code");
    const value = Object.fromEntries(["standaloneMerchantId", "marketplaceMerchantId", "currency", "country"].filter((k) => i[k] !== undefined).map((k) => [k, i[k]]));
    const v = Number((await x.c.query("select coalesce(max(version),0) v from config where org_id=$1 and key='kiorly_pay' and layer='ORGANIZATION'", [x.orgId])).rows[0].v) + 1;
    await x.c.query("insert into config(org_id, key, layer, version, value, created_by, reason) values($1,'kiorly_pay','ORGANIZATION',$2,$3,$4,$5)", [x.orgId, v, JSON.stringify(value), x.p.userId, typeof i.reason === "string" ? i.reason.slice(0, 300) : "Kiorly Pay onboarding"]);
    return { version: v };
  });

  /** Model for an invoice: STANDALONE today (see the module note); MARKETPLACE only for an invoice that came from a Kiorex booking. */
  const modelFor = (inv: Invoice & { source?: string }): OperatingModel => (inv.source === "KIOREX" ? "MARKETPLACE" : "STANDALONE");

  const plan = op({ name: "kiorly-pay-plan", perm: BILL }, async (x, i: Rec) => {
    gate(x);
    const id = ident(i.invoiceId, "invoiceId"); const r = (await x.c.query("select * from invoices where org_id=$1 and id=$2", [x.orgId, id])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "invoice");
    const inv = r.invoice as Invoice & { source?: string }; if (r.status !== "ISSUED" && inv.status !== "ISSUED") throw new DomainError("INVALID_TRANSITION", "only an issued invoice is paid online");
    const open = Number((await x.c.query("select coalesce(sum(amount_minor - captured_minor),0)::bigint s from online_payments where org_id=$1 and subject_type='dental_invoice' and subject_id=$2 and status <> all($3)", [x.orgId, id, FINAL_INTENT])).rows[0].s);
    const left = balance(inv) - open;
    if (left <= 0) throw new DomainError("NOTHING_DUE", "nothing is left to pay on this invoice (including payments already started)");
    const amount = i.amountMinor === undefined ? left : Number(i.amountMinor);
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new DomainError("BAD_REQUEST", "amountMinor must be a positive whole number of minor units");
    if (amount > left) throw new DomainError("OVERPAYMENT", "the amount is more than the balance left after the payments already started");
    const model = modelFor(inv); const cfg = await settings(x);
    const n = Number((await x.c.query("select count(*)::int n from online_payments where org_id=$1 and subject_type='dental_invoice' and subject_id=$2", [x.orgId, id])).rows[0].n) + 1;
    return { invoiceId: id, amount, model, merchantId: merchantFor(cfg, model, fail), currency: inv.currency, country: cfg.country ?? "EG", n, purpose: amount === balance(inv) && open === 0 ? "FULL" : "PARTIAL" };
  });
  const record = op({ name: "kiorly-pay-record", perm: BILL, write: true, entity: "invoice" }, async (x, i: Rec) => {
    await recordIntent(x.c, { orgId: x.orgId, intentId: String(i.intentId), subjectType: "dental_invoice", subjectId: String(i.invoiceId), purpose: String(i.purpose), model: i.model as OperatingModel, merchantId: String(i.merchantId), amountMinor: Number(i.amount), currency: String(i.currency), status: String(i.status), checkoutUrl: (i.checkoutUrl as string | null) ?? null, by: x.p.userId, now: x.now });
    return view((await x.c.query("select * from online_payments where org_id=$1 and intent_id=$2", [x.orgId, i.intentId])).rows[0]);
  });
  const view = (r: Rec) => ({ intentId: r.intent_id, purpose: r.purpose, model: r.model, amountMinor: Number(r.amount_minor), currency: r.currency, status: r.status, capturedMinor: Number(r.captured_minor), refundedMinor: Number(r.refunded_minor), payUrl: r.checkout_url ?? null });

  /** Starts an online payment on an issued invoice: the whole balance, or `amountMinor` for a partial payment or an instalment. The provider call is outside any transaction. */
  async function start(p: Parameters<typeof plan>[0], i: Rec, key: string) {
    const pl = await plan(p, i);
    // a Kiorly Pay payment link: its intent exists up front (intentId), so the callbacks name an intent recorded here
    let link: Awaited<ReturnType<PayClientPort["createPaymentLink"]>>;
    try {
      link = await client().createPaymentLink({ merchantRef: { orgId: p.orgId, merchantId: pl.merchantId }, subject: { type: "dental_invoice", id: pl.invoiceId }, amount: { amountMinor: pl.amount, currency: pl.currency }, captureMode: "AUTO", country: pl.country, channel: i.channel === "web" ? "web" : "pos", metadata: { purpose: pl.purpose }, ttlSeconds: 72 * 3600 }, { idempotencyKey: `den.${pl.invoiceId}.${pl.n}.${key}`.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 120) });
    } catch (e) { return payError(e); }
    if (!link.intentId) throw new DomainError("PAY_UNAVAILABLE", "Kiorly Pay answered without the link's payment id; nothing was recorded");
    const out = await record(p, { invoiceId: pl.invoiceId, intentId: link.intentId, purpose: pl.purpose, model: pl.model, merchantId: pl.merchantId, amount: pl.amount, currency: pl.currency, status: "REQUIRES_METHOD", checkoutUrl: link.url }, `${key}:rec`);
    return out;
  }
  const list = op({ name: "kiorly-pay-list", perm: ["dental.billing.view"] }, async (x, i: Rec) => {
    const rows = (await x.c.query("select * from online_payments where org_id=$1 and subject_type='dental_invoice' and subject_id=$2 order by created_at", [x.orgId, ident(i.invoiceId, "invoiceId")])).rows;
    const refunds = (await x.c.query("select refund_id, intent_id, amount_minor, status from online_refunds where org_id=$1 and intent_id = any($2) order by created_at", [x.orgId, rows.map((r: Rec) => r.intent_id)])).rows;
    return { payments: rows.map((r: Rec) => ({ ...view(r), refunds: refunds.filter((f: Rec) => f.intent_id === r.intent_id).map((f: Rec) => ({ refundId: f.refund_id, amountMinor: Number(f.amount_minor), status: f.status })) })) };
  });

  const refundCheck = op({ name: "kiorly-pay-refund-check", perm: BILL }, async (x, i: Rec) => {
    // no flag check: with dental.kiorly_pay off, payments already made stay serviceable (contracts 1.50.0), so their refunds still go through Kiorly Pay
    const r = (await x.c.query("select * from online_payments where org_id=$1 and intent_id=$2 and subject_type='dental_invoice' and subject_id=$3", [x.orgId, ident(i.intentId, "intentId"), ident(i.invoiceId, "invoiceId")])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "online payment");
    const amount = Number(i.amountMinor); if (!Number.isSafeInteger(amount) || amount <= 0) throw new DomainError("BAD_REQUEST", "amountMinor must be a positive whole number of minor units");
    if (typeof i.reason !== "string" || i.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a refund needs a reason");
    const pending = (await x.c.query("select coalesce(sum(amount_minor),0)::bigint s, count(*)::int n from online_refunds where org_id=$1 and intent_id=$2 and status <> 'FAILED'", [x.orgId, r.intent_id])).rows[0];
    if (Number(pending.s) + amount > Number(r.captured_minor)) throw new DomainError("REFUND_TOO_LARGE", "the refund is more than was captured (including refunds already requested)");
    return { intentId: r.intent_id as string, amount, n: Number(pending.n) + 1, reason: i.reason.trim().slice(0, 300) };
  });
  const refundRecord = op({ name: "kiorly-pay-refund-record", perm: BILL, write: true, entity: "invoice" }, async (x, i: Rec) => {
    await x.c.query("insert into online_refunds(org_id, refund_id, intent_id, amount_minor, status, reason, last_sequence, created_at) values($1,$2,$3,$4,'REQUESTED',$5,0,$6) on conflict (org_id, refund_id) do nothing", [x.orgId, i.refundId, i.intentId, i.amount, i.reason, x.now]);
    return { refundId: i.refundId, amountMinor: i.amount, status: "REQUESTED" };
  });
  async function refund(p: Parameters<typeof plan>[0], i: Rec, key: string) {
    const ck = await refundCheck(p, i);
    let rf: Awaited<ReturnType<PayClientPort["createRefund"]>>;
    try { rf = await client().createRefund(ck.intentId, { orgId: p.orgId, amountMinor: ck.amount, reason: "invoice refund" }, { idempotencyKey: `den.refund.${ck.intentId}.${ck.n}`.slice(0, 120) }); } catch (e) { return payError(e); }
    return refundRecord(p, { ...ck, refundId: rf.id }, `${key}:rf`);
  }

  /** The signed product callback: receipts posted through the billing desk's own path, as the Kiorly Pay system actor. */
  async function callback(raw: string, headers: Record<string, string | string[] | undefined>) {
    if (!d.payVerify || !d.payCallbackSecrets?.length) throw new DomainError("PAY_NOT_CONFIGURED", "payment callbacks are not configured");
    const sys = (c: Ctx["c"], orgId: string, key: string) => ({ c, orgId, key, now: d.now(), p: { userId: "kiorly-pay", orgId, role: "SYSTEM", permissions: [] } } as unknown as Ctx);
    return receivePayCallback<Ctx["c"]>(d.db, { product: PRODUCT_CODE, secrets: d.payCallbackSecrets, verify: d.payVerify, now: d.now, fail, hooks: {
      async onCaptured(c, row, delta, intentId) {
        await applyReceipt(sys(c, row.org_id, `kp-${intentId}-${Number(row.captured_minor) + delta}`), row.subject_id, { kind: "PAYMENT", amountMinor: delta, method: "KIORLY_PAY", reference: intentId.slice(0, 80), ledgerAccount: `PSP:${row.model}` });
        await audit(c, row.org_id, "kiorly-pay", "ONLINE_PAYMENT_CAPTURED", "invoice", row.subject_id, { intentId, amountMinor: delta, model: row.model });
      },
      async onRefundSucceeded(c, row, r) {
        const cap = (await c.query("select posting_key from ledger_entries where org_id=$1 and source_type='invoice' and source_id=$2 and kind='PAYMENT' and debit_account=$3 order by id desc limit 1", [row.org_id, row.subject_id, `PSP:${row.model}`])).rows[0]?.posting_key as string | undefined;
        await applyReceipt(sys(c, row.org_id, `kpr-${r.refundId}`), row.subject_id, { kind: "REFUND", amountMinor: r.amountMinor, method: "KIORLY_PAY", reference: r.refundId.slice(0, 80), ledgerAccount: `PSP:${row.model}`, ...(cap ? { mirrorsKey: cap } : {}) });
        await c.query("update online_payments set refunded_minor = refunded_minor + $3 where org_id=$1 and intent_id=$2", [row.org_id, row.intent_id, r.amountMinor]);
        await audit(c, row.org_id, "kiorly-pay", "ONLINE_REFUND_SUCCEEDED", "invoice", row.subject_id, { intentId: row.intent_id, refundId: r.refundId, amountMinor: r.amountMinor });
      },
    } }, { body: raw, headers });
  }
  return { kpSetMerchants: setMerchants, kpStart: start, kpList: list, kpRefund: refund, kpCallback: callback };
}
