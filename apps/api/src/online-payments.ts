import { DomainError, paymentMachine } from "@kiorly/radiology-domain";
import { linkIntentId, merchantFor, postLedger, receivePayCallback, recordIntent, FINAL_INTENT, payRedirectAllowed } from "@kiorly/vertical-framework";
import type { CallbackVerifier, OnlinePayOrgConfig, OperatingModel, PayClientPort } from "@kiorly/vertical-framework";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit, transitionRow } from "./db.ts";
import type { Db, Tx } from "./db.ts";
import { flagOn } from "./pacs-integration.ts";
import { getConfig } from "./setup.ts";

/**
 * Kiorly Pay online payments for Radiology bookings (WS5, mandate 18, 32, 33), behind the launch-locked flag radiology.kiorly_pay (off).
 *  - Deposit (half the booking amount, as at the front desk) or full payment, as a Kiorly Pay intent created through the signed product API.
 *  - Model A (STANDALONE: the centre's own merchant account, no Kiorex commission) for direct bookings. Model B (MARKETPLACE, bookings.channel = KIOREX) is
 *    REFUSED (MARKETPLACE_PAYMENT_NOT_ENABLED) until founder decision FD-R05 (listing, price display, commission); its merchant and ledger account stay reserved. The two merchants come from the organisation's kiorly_pay configuration, set by a Kiorly administrator.
 *  - The booking's payment state and the ledger move ONLY on the platform's signed callback (vertical-framework receivePayCallback); a redirect, a pay-link
 *    visit or a GET never changes anything. Ledger accounts are per model (PSP:STANDALONE, PSP:MARKETPLACE), so the two books never mix.
 *  - Refunds are requested here and posted only when the refund's own event says SUCCEEDED; never more than captured.
 *  - Nothing clinical leaves: the subject is the booking id; metadata carries only the purpose.
 */
export const KIORLY_PAY_FLAG = "radiology.kiorly_pay";
export const PRODUCT_CODE = "RADIOLOGY";
export interface PayDeps { db: Db; now: () => string; payClient?: PayClientPort | null; payCallbackSecrets?: string[]; payVerify?: CallbackVerifier }

const fail = (code: string, message: string) => new DomainError(code, message);
const payError = (e: unknown): never => {
  const s = (e as { status?: number; body?: { code?: string } }); if (typeof s?.status === "number" && s.status < 500 && s.body?.code) throw new DomainError(`PAY_${s.body.code}`, `Kiorly Pay refused the request (${s.body.code})`);
  throw new DomainError("PAY_UNAVAILABLE", "Kiorly Pay could not be reached; nothing was charged");
};

export function onlinePaymentsApi(d: PayDeps) {
  const { db } = d;
  const client = () => { if (!d.payClient) throw new DomainError("PAY_NOT_CONFIGURED", "online payment is not configured for this deployment"); return d.payClient; };
  const gate = async (c: Tx, orgId: string) => { if (!(await flagOn(c, orgId, KIORLY_PAY_FLAG))) throw new DomainError("FEATURE_DISABLED", `${KIORLY_PAY_FLAG} is off for this organisation`); };

  /** Starts (or returns the open) online payment for a booking. The provider call happens outside any database transaction. */
  async function start(p: Principal, bookingId: string, i: { purpose?: unknown; channel?: unknown; returnUrl?: unknown }) {
    requirePermission(p, "radiology.register");
    const purpose = i.purpose === "DEPOSIT" ? "DEPOSIT" : i.purpose === "FULL" ? "FULL" : (() => { throw new DomainError("INVALID_INPUT", "purpose is DEPOSIT or FULL"); })();
    const channel = i.channel === undefined ? "pos" : ["web", "ios", "android", "pos"].includes(String(i.channel)) ? String(i.channel) as "web" | "pos" : (() => { throw new DomainError("INVALID_INPUT", "channel is web, ios, android or pos"); })();
    const plan = await db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const b = (await c.query("select id, channel, state from bookings where id=$1", [bookingId])).rows[0]; if (!b) throw new DomainError("NOT_FOUND", "booking");
      if (["CANCELLED", "NO_SHOW"].includes(b.state)) throw new DomainError("BOOKING_CLOSED", "the booking is cancelled or a no-show");
      const pay = (await c.query("select * from payments where booking_id=$1", [bookingId])).rows[0]; if (!pay) throw new DomainError("NOT_FOUND", "payment");
      const amount = Number(pay.amount_minor), paid = Number(pay.paid_minor);
      const due = purpose === "DEPOSIT" ? Math.floor(amount / 2) - paid : amount - paid;
      if (due <= 0) throw new DomainError("NOTHING_DUE", purpose === "DEPOSIT" ? "the deposit is already paid" : "the booking is already paid");
      const open = (await c.query("select * from online_payments where org_id=$1 and subject_type='radiology_booking' and subject_id=$2 and purpose=$3 and status <> all($4) and captured_minor = 0 order by created_at desc limit 1", [p.orgId, bookingId, purpose, FINAL_INTENT])).rows[0];
      const model: OperatingModel = b.channel === "KIOREX" ? "MARKETPLACE" : "STANDALONE";
      // model B (a booking that came through Kiorex) stays off until founder decision FD-R05 (marketplace imaging listing, price display, commission); model A is unaffected
      if (model === "MARKETPLACE") throw new DomainError("MARKETPLACE_PAYMENT_NOT_ENABLED", "online payment of bookings made through Kiorex waits for founder decision FD-R05; take the payment at the centre");
      const cfg = await getConfig<OnlinePayOrgConfig>(c, p.orgId, "kiorly_pay", {});
      return { open, model, merchantId: merchantFor(cfg, model, fail), due, paid, currency: cfg.currency ?? "EGP", country: cfg.country ?? "EG" };
    });
    if (plan.open) return view(plan.open, true);
    const key = `rad.${bookingId}.${purpose}.${plan.paid}`.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 120);
    // a Kiorly Pay payment link: its intent exists up front (intentId), so the callbacks name an intent recorded here; a replay of the key returns the same link
    let link: Awaited<ReturnType<PayClientPort["createPaymentLink"]>>;
    try {
      link = await client().createPaymentLink({ merchantRef: { orgId: p.orgId, merchantId: plan.merchantId }, subject: { type: "radiology_booking", id: bookingId }, amount: { amountMinor: plan.due, currency: plan.currency }, expiresInSec: 72 * 3600 }, { idempotencyKey: key });
    } catch (e) { return payError(e); }
    const linkIntent = linkIntentId(link);
    if (!linkIntent) throw new DomainError("PAY_UNAVAILABLE", "Kiorly Pay answered without the link's payment id; nothing was recorded");
    const intent = { id: linkIntent, status: "REQUIRES_METHOD" }; const checkoutUrl = link.url;
    // Kiorly Pay threat 5: a payer is only sent to a trusted checkout host (PAY_REDIRECT_HOSTS or the Kiorly Pay host; strict in production)
    if (!payRedirectAllowed(checkoutUrl)) throw new DomainError("CHECKOUT_HOST_NOT_ALLOWED", "Kiorly Pay returned a checkout on a host that is not allowed; set PAY_REDIRECT_HOSTS");
    return db.tenant(p.orgId, async (c) => {
      await recordIntent(c, { orgId: p.orgId, intentId: intent.id, subjectType: "radiology_booking", subjectId: bookingId, purpose, model: plan.model, merchantId: plan.merchantId, amountMinor: plan.due, currency: plan.currency, status: intent.status, checkoutUrl, by: p.userId, now: d.now() });
      await audit(c, p.orgId, p.userId, "ONLINE_PAYMENT_STARTED", "booking", bookingId, { intentId: intent.id, purpose, model: plan.model, amountMinor: plan.due });
      return view((await c.query("select * from online_payments where org_id=$1 and intent_id=$2", [p.orgId, intent.id])).rows[0], false);
    });
  }
  const view = (r: Record<string, unknown>, replayed: boolean) => ({ intentId: r.intent_id, purpose: r.purpose, model: r.model, amountMinor: Number(r.amount_minor), currency: r.currency, status: r.status, capturedMinor: Number(r.captured_minor), refundedMinor: Number(r.refunded_minor), payUrl: r.checkout_url ?? null, replayed });

  async function list(p: Principal, bookingId: string) {
    requirePermission(p, "radiology.register");
    return db.tenant(p.orgId, async (c) => {
      const rows = (await c.query("select * from online_payments where org_id=$1 and subject_type='radiology_booking' and subject_id=$2 order by created_at", [p.orgId, bookingId])).rows;
      const refunds = (await c.query("select refund_id, intent_id, amount_minor, status from online_refunds where org_id=$1 and intent_id = any($2) order by created_at", [p.orgId, rows.map((r) => r.intent_id)])).rows;
      return rows.map((r) => ({ ...view(r, false), refunds: refunds.filter((x) => x.intent_id === r.intent_id).map((x) => ({ refundId: x.refund_id, amountMinor: Number(x.amount_minor), status: x.status })) }));
    });
  }

  /** Requests a refund of a captured online payment. Money is posted only when the refund's own SUCCEEDED event arrives. */
  async function refund(p: Principal, bookingId: string, intentId: string, i: { amountMinor?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.finance.view");
    const amount = Number(i.amountMinor); const reason = typeof i.reason === "string" ? i.reason.trim() : "";
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new DomainError("INVALID_INPUT", "amountMinor must be a positive whole number of minor units");
    if (reason.length < 3) throw new DomainError("REASON_REQUIRED", "a refund needs a reason");
    const n = await db.tenant(p.orgId, async (c) => {
      // no flag check: with radiology.kiorly_pay off, payments already made stay serviceable (contracts 1.50.0), so their refunds still go through Kiorly Pay
      const r = (await c.query("select * from online_payments where org_id=$1 and intent_id=$2 and subject_type='radiology_booking' and subject_id=$3 for update", [p.orgId, intentId, bookingId])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "online payment");
      const pending = (await c.query("select coalesce(sum(amount_minor),0)::bigint s, count(*)::int n from online_refunds where org_id=$1 and intent_id=$2 and status <> 'FAILED'", [p.orgId, intentId])).rows[0];
      if (Number(pending.s) + amount > Number(r.captured_minor)) throw new DomainError("REFUND_EXCEEDS_PAID", "the refund is more than was captured (including refunds already requested)");
      return Number(pending.n) + 1;
    });
    let rf: Awaited<ReturnType<PayClientPort["createRefund"]>>;
    try { rf = await client().createRefund(intentId, { orgId: p.orgId, amountMinor: amount, reason: "booking refund" }, { idempotencyKey: `rad.refund.${intentId}.${n}`.slice(0, 120) }); } catch (e) { return payError(e); }
    return db.tenant(p.orgId, async (c) => {
      await c.query("insert into online_refunds(org_id, refund_id, intent_id, amount_minor, status, reason, last_sequence, created_at) values($1,$2,$3,$4,'REQUESTED',$5,0,$6) on conflict (org_id, refund_id) do nothing", [p.orgId, rf.id, intentId, amount, reason.slice(0, 300), d.now()]);
      await audit(c, p.orgId, p.userId, "ONLINE_REFUND_REQUESTED", "booking", bookingId, { intentId, refundId: rf.id, amountMinor: amount, reason: reason.slice(0, 300) });
      return { refundId: rf.id, amountMinor: amount, status: "REQUESTED" };
    });
  }

  /** On booking cancellation: open intents that took no money are cancelled at the gateway (best effort; a late success still arrives as a callback). */
  async function cancelOpen(orgId: string, bookingId: string) {
    if (!d.payClient) return;
    const rows = await db.tenant(orgId, async (c) => (await c.query("select intent_id from online_payments where org_id=$1 and subject_type='radiology_booking' and subject_id=$2 and captured_minor = 0 and status <> all($3)", [orgId, bookingId, FINAL_INTENT])).rows);
    for (const r of rows) { try { await d.payClient.cancelIntent(r.intent_id, { orgId }, { idempotencyKey: `rad.cancel.${r.intent_id}`.slice(0, 120) }); } catch { /* the gateway refused (already paid or gone): the callback tells us */ } }
  }

  /** The signed product callback (no session: the signature is the authentication). */
  async function callback(raw: string, headers: Record<string, string | string[] | undefined>) {
    if (!d.payVerify || !d.payCallbackSecrets?.length) throw new DomainError("PAY_NOT_CONFIGURED", "payment callbacks are not configured");
    return receivePayCallback(db, { product: PRODUCT_CODE, secrets: d.payCallbackSecrets, verify: d.payVerify, now: d.now, fail, hooks: {
      async onCaptured(c, row, delta, intentId) {
        const pay = (await c.query("select * from payments where booking_id=$1 for update", [row.subject_id])).rows[0]; if (!pay) return;
        const amount = Number(pay.amount_minor), paid = Number(pay.paid_minor) + delta;
        const ev = paid >= amount ? "pay_full" : "pay_deposit";
        if (paymentMachine.transitions[pay.state as keyof typeof paymentMachine.transitions]?.[ev as never]) await transitionRow(c, "payments", paymentMachine, pay.id, ev, { key: `online:${intentId}:${Number(row.captured_minor) + delta}`, actor: "kiorly-pay", at: d.now() });
        await c.query("update payments set paid_minor = least(amount_minor, paid_minor + $2) where id=$1", [pay.id, delta]);
        await postLedger(c, row.org_id, { postingKey: `online:${intentId}:captured:${Number(row.captured_minor) + delta}`, kind: "PAYMENT", debit: `PSP:${row.model}`, credit: "PATIENT_DEPOSITS", amountMinor: delta, currency: row.currency, sourceType: "booking", sourceId: row.subject_id });
        await audit(c, row.org_id, "kiorly-pay", "ONLINE_PAYMENT_CAPTURED", "booking", row.subject_id, { intentId, amountMinor: delta, model: row.model });
      },
      async onRefundSucceeded(c, row, r) {
        const pay = (await c.query("select * from payments where booking_id=$1 for update", [row.subject_id])).rows[0]; if (!pay) return;
        const full = Number(pay.refunded_minor) + r.amountMinor >= Number(pay.paid_minor);
        await transitionRow(c, "payments", paymentMachine, pay.id, full ? "refund_full" : "refund_part", { key: `online-refund:${r.refundId}`, actor: "kiorly-pay", at: d.now() });
        await c.query("update payments set refunded_minor = refunded_minor + $2 where id=$1", [pay.id, r.amountMinor]);
        await c.query("update online_payments set refunded_minor = refunded_minor + $3 where org_id=$1 and intent_id=$2", [row.org_id, row.intent_id, r.amountMinor]);
        const cap = (await c.query("select posting_key from ledger_entries where org_id=$1 and posting_key like $2 order by id desc limit 1", [row.org_id, `online:${row.intent_id}:captured:%`])).rows[0]?.posting_key as string | undefined;
        await postLedger(c, row.org_id, { postingKey: `online-refund:${r.refundId}`, kind: "REFUND", debit: "PATIENT_DEPOSITS", credit: `PSP:${row.model}`, amountMinor: r.amountMinor, currency: row.currency, sourceType: "booking", sourceId: row.subject_id, ...(cap ? { mirrorsKey: cap } : {}) });
        await audit(c, row.org_id, "kiorly-pay", "ONLINE_REFUND_SUCCEEDED", "booking", row.subject_id, { intentId: row.intent_id, refundId: r.refundId, amountMinor: r.amountMinor });
      },
      async onStatus(c, row, status) { await c.query("update online_payments set status=$3 where org_id=$1 and intent_id=$2", [row.org_id, row.intent_id, status]); },
    } }, { body: raw, headers });
  }
  return { onlinePaymentStart: start, onlinePaymentList: list, onlineRefund: refund, onlinePaymentCancelOpen: cancelOpen, payCallback: callback };
}
