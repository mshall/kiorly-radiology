import { DomainError, FINAL_INTENT, linkIntentId, merchantFor, receivePayCallback, recordIntent, payRedirectAllowed } from "@kiorly/vertical-framework";
import type { OnlinePayOrgConfig, OperatingModel, PayClientPort } from "@kiorly/vertical-framework";
import { balance, invoiceTotal, paidNet } from "@kiorly/dental-domain";
import { validateCheckoutAction } from "@kiorex/pay-contract/client";
import { createHash } from "node:crypto";
import type { Invoice } from "@kiorly/dental-domain";
import { audit } from "./db.ts";
import { GateError, ident } from "./core.ts";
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
const sha8 = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 24);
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

  /** What one online payment on an invoice would be (amount, model, merchant, purpose); `patientRef` limits it to that patient's own invoices. */
  async function planCore(x: Ctx, i: Rec, patientRef?: string) {
    gate(x);
    const id = ident(i.invoiceId, "invoiceId"); const r = (await x.c.query("select * from invoices where org_id=$1 and id=$2", [x.orgId, id])).rows[0];
    if (!r || (patientRef !== undefined && r.patient_ref !== patientRef)) throw new DomainError("NOT_FOUND", "invoice"); // another patient's invoice does not exist for this patient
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
  }
  const plan = op({ name: "kiorly-pay-plan", perm: BILL }, (x, i: Rec) => planCore(x, i));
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
      link = await client().createPaymentLink({ merchantRef: { orgId: p.orgId, merchantId: pl.merchantId }, subject: { type: "dental_invoice", id: pl.invoiceId }, amount: { amountMinor: pl.amount, currency: pl.currency }, expiresInSec: 72 * 3600 }, { idempotencyKey: `den.${pl.invoiceId}.${pl.n}.${key}`.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 120) });
    } catch (e) { return payError(e); }
    const linkIntent = linkIntentId(link);
    if (!linkIntent) throw new DomainError("PAY_UNAVAILABLE", "Kiorly Pay answered without the link's payment id; nothing was recorded");
    // Kiorly Pay threat 5: a payer is only sent to a trusted checkout host (PAY_REDIRECT_HOSTS or the Kiorly Pay host; strict in production)
    if (!payRedirectAllowed(link.url)) throw new DomainError("CHECKOUT_HOST_NOT_ALLOWED", "Kiorly Pay returned a checkout on a host that is not allowed; set PAY_REDIRECT_HOSTS");
    const out = await record(p, { invoiceId: pl.invoiceId, intentId: linkIntent, purpose: pl.purpose, model: pl.model, merchantId: pl.merchantId, amount: pl.amount, currency: pl.currency, status: "REQUIRES_METHOD", checkoutUrl: link.url }, `${key}:rec`);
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
  // ───────────── patient side (Kiorex patient app): only that patient's own invoices, payments and refunds ─────────────
  // Two ways in, same operations: a PATIENT token scoped by its patientRef (/v1/me/*), or the Kiorex platform's service credential (dental.patient_service)
  // acting for a Kiorex user who linked their account with a one-time code (/v1/service/pay/*, the dental-care proxy): the link must exist, be unrevoked,
  // and dental.patient_app must be on, exactly as for /v1/service/patient-home.
  const PAT = ["@PATIENT", "dental.patient_service"];
  const me = async (x: Ctx, i: Rec): Promise<string> => {
    if (x.p.role === "PATIENT") return String(x.p.patientRef);
    if (!x.flags.has("dental.patient_app")) throw new GateError("FEATURE_DISABLED", "dental.patient_app is off for this organisation", { key: "dental.patient_app", scope: "org" });
    const ref = ident(i?.patientRef, "patientRef"), user = ident(i?.kiorexUserRef, "kiorexUserRef");
    if (!(await x.c.query("select 1 from patient_links where org_id=$1 and kiorex_user_ref=$2 and patient_ref=$3 and revoked_at is null", [x.orgId, user, ref])).rowCount) throw new DomainError("NOT_LINKED", "this account is not linked to that patient record");
    return ref;
  };
  const withRefunds = async (x: Ctx, rows: Rec[]) => {
    const refunds = rows.length ? (await x.c.query("select refund_id, intent_id, amount_minor, status, created_at from online_refunds where org_id=$1 and intent_id = any($2) order by created_at", [x.orgId, rows.map((r) => r.intent_id)])).rows : [];
    return rows.map((r) => ({ invoiceId: r.subject_id, ...view(r), createdAt: new Date(r.created_at).toISOString(), refunds: refunds.filter((f: Rec) => f.intent_id === r.intent_id).map((f: Rec) => ({ refundId: f.refund_id, amountMinor: Number(f.amount_minor), status: f.status, createdAt: new Date(f.created_at).toISOString() })) }));
  };
  const myPayments = (x: Ctx, ref: string, intentId?: string) => x.c.query(
    `select o.* from online_payments o join invoices v on v.org_id=o.org_id and v.id=o.subject_id where o.org_id=$1 and o.subject_type='dental_invoice' and v.patient_ref=$2 ${intentId ? "and o.intent_id=$3" : ""} order by o.created_at desc limit 200`,
    intentId ? [x.orgId, ref, intentId] : [x.orgId, ref]).then((q) => q.rows as Rec[]);

  /** The patient's open invoices (issued, something left to pay), each with its plan and the instalments already started or paid online. */
  const patientInvoices = op({ name: "kiorly-pay-patient-invoices", perm: PAT }, async (x, i: Rec) => {
    gate(x); const ref = await me(x, i);
    const rows = (await x.c.query("select id, plan_id, invoice from invoices where org_id=$1 and patient_ref=$2 and status='ISSUED' order by created_at desc limit 100", [x.orgId, ref])).rows;
    const out = [];
    for (const r of rows) {
      const inv = r.invoice as Invoice; const left = balance(inv); if (left <= 0) continue;
      const pays = await withRefunds(x, (await x.c.query("select * from online_payments where org_id=$1 and subject_type='dental_invoice' and subject_id=$2 order by created_at", [x.orgId, r.id])).rows);
      const started = pays.filter((q) => !FINAL_INTENT.includes(q.status)).reduce((a, q) => a + (q.amountMinor - q.capturedMinor), 0);
      out.push({ invoiceId: r.id, number: inv.number, planId: r.plan_id ?? null, currency: inv.currency, issuedAt: inv.issuedAt ?? null, totalMinor: invoiceTotal(inv), paidMinor: paidNet(inv), balanceMinor: left, startedMinor: started, payableMinor: Math.max(0, left - started), instalments: pays });
    }
    return { invoices: out };
  });
  const patientPlan = op({ name: "kiorly-pay-patient-plan", perm: PAT }, async (x, i: Rec) => planCore(x, i, await me(x, i)));
  const patientRecord = op({ name: "kiorly-pay-patient-record", perm: PAT, write: true, entity: "invoice" }, async (x, i: Rec) => {
    await recordIntent(x.c, { orgId: x.orgId, intentId: String(i.intentId), subjectType: "dental_invoice", subjectId: String(i.invoiceId), purpose: String(i.purpose), model: i.model as OperatingModel, merchantId: String(i.merchantId), amountMinor: Number(i.amount), currency: String(i.currency), status: String(i.status), checkoutUrl: (i.checkoutUrl as string | null) ?? null, by: (x.p.role === "PATIENT" ? `patient:${x.p.userId}` : `kiorex-user:${String(i.kiorexUserRef)}`).slice(0, 120), now: x.now });
    return { intentId: i.intentId, invoiceId: i.invoiceId, purpose: i.purpose, amountMinor: Number(i.amount), currency: i.currency, status: i.status, nextAction: i.nextAction ?? null };
  });
  const patientReplay = op({ name: "kiorly-pay-patient-replay", perm: PAT }, async (x, i: Rec) => { await me(x, i); return (await x.c.query("select result from commands where org_id=$1 and key=$2", [x.orgId, i.key])).rows[0]?.result ?? null; });
  const METHODS = ["card", "wallet", "cash_reference", "bank_transfer", "qr", "bnpl"]; // the served families a payer can choose (pos is the front desk's)
  /**
   * The patient starts a payment on one of their invoices: the whole payable balance, or `amountMinor` for an instalment. The intent is created with the
   * chosen method family, so Kiorly Pay confirms it at once and answers with the standard CheckoutAction the app renders. The invoice moves only on the
   * platform's signed callback, as for the desk. Retrying with the same Idempotency-Key returns the first answer (and the same Kiorly Pay intent).
   */
  async function patientStart(p: Parameters<typeof plan>[0], i: Rec, key: string) {
    if (!key) throw new DomainError("IDEMPOTENCY_KEY_REQUIRED", "writes need an Idempotency-Key");
    const who = p.role === "PATIENT" ? {} : { patientRef: i.patientRef, kiorexUserRef: i.kiorexUserRef }; // the service plane names the linked patient in each call
    const k = (p.role === "PATIENT" ? `pat:${p.userId}:${key}` : `svc:${String(i.kiorexUserRef)}:${String(i.patientRef)}:${key}`).slice(0, 200);
    const prior = await patientReplay(p, { ...who, key: `${k}:rec` }); if (prior) return prior;
    if (!METHODS.includes(String(i.method))) throw new DomainError("METHOD_NOT_ALLOWED", `method is one of ${METHODS.join(", ")}`);
    const channel = i.channel === undefined ? "web" : String(i.channel); if (!["web", "ios", "android"].includes(channel)) throw new DomainError("BAD_REQUEST", "channel is web, ios or android");
    if (i.returnUrl !== undefined && (typeof i.returnUrl !== "string" || i.returnUrl.length > 500 || !/^https:\/\//.test(i.returnUrl))) throw new DomainError("BAD_REQUEST", "returnUrl is an https URL of at most 500 characters");
    const pl = await patientPlan(p, i);
    let it: Awaited<ReturnType<PayClientPort["createIntent"]>>;
    try {
      it = await client().createIntent({ merchantRef: { orgId: p.orgId, merchantId: pl.merchantId }, subject: { type: "dental_invoice", id: pl.invoiceId }, amount: { amountMinor: pl.amount, currency: pl.currency }, captureMode: "AUTO", method: String(i.method), country: pl.country, channel: channel as "web", ...(i.returnUrl ? { returnUrl: i.returnUrl } : {}), metadata: { purpose: pl.purpose } }, { idempotencyKey: `den.pat.${sha8(k)}.${pl.invoiceId}`.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 120) });
    } catch (e) { return payError(e); }
    if (typeof it?.id !== "string" || !it.id) throw new DomainError("PAY_UNAVAILABLE", "Kiorly Pay answered without a payment id; nothing was recorded");
    const action = it.nextAction && validateCheckoutAction(it.nextAction).length === 0 && (it.nextAction.type !== "redirect" || payRedirectAllowed((it.nextAction as { url: string }).url)) ? it.nextAction : null; // an action the app cannot render is not passed on: the app polls the status instead
    const url = action?.type === "redirect" && payRedirectAllowed((action as { url: string }).url) ? (action as { url: string }).url : null; // threat 5: never a redirect to an untrusted host
    return patientRecord(p, { invoiceId: pl.invoiceId, intentId: it.id, purpose: pl.purpose, model: pl.model, merchantId: pl.merchantId, amount: pl.amount, currency: pl.currency, status: String(it.status ?? "REQUIRES_ACTION"), checkoutUrl: url, nextAction: action, ...(p.role === "PATIENT" ? {} : { kiorexUserRef: i.kiorexUserRef }) }, `${k}:rec`);
  }
  const patientPayments = op({ name: "kiorly-pay-patient-payments", perm: PAT }, async (x, i: Rec) => ({ payments: await withRefunds(x, await myPayments(x, await me(x, i))) }));
  const patientPayment = op({ name: "kiorly-pay-patient-payment", perm: PAT }, async (x, i: Rec) => {
    const rows = await myPayments(x, await me(x, i), ident(i.intentId, "intentId")); if (!rows.length) throw new DomainError("NOT_FOUND", "payment");
    return (await withRefunds(x, rows))[0];
  });
  const patientRefunds = op({ name: "kiorly-pay-patient-refunds", perm: PAT }, async (x, i: Rec) => ({ refunds: (await withRefunds(x, await myPayments(x, await me(x, i)))).flatMap((q) => q.refunds.map((f) => ({ ...f, intentId: q.intentId, invoiceId: q.invoiceId, currency: q.currency }))) }));

  return { kpSetMerchants: setMerchants, kpStart: start, kpList: list, kpRefund: refund, kpCallback: callback,
    kpPatientInvoices: patientInvoices, kpPatientStart: patientStart, kpPatientPayments: patientPayments, kpPatientPayment: patientPayment, kpPatientRefunds: patientRefunds };
}
