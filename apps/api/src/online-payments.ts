import { DomainError, paymentMachine } from "@kiorly/radiology-domain";
import { useRefundApproval } from "./accounting.ts";
import { DomainError as VfError, cancelOpenIntents, payClientOf, payKey, paymentsWithRefunds, recordRefundRequest, refundCheck, requestRefund, startPaymentLink, merchantFor, postLedger, receivePayCallback, recordIntent, FINAL_INTENT } from "@kiorly/vertical-framework";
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

export function onlinePaymentsApi(d: PayDeps) {
  const { db } = d;
  // S24 merge (KVF 1.8 pay-intent): the client, the pay link, the refund check and request, the list and the cancellation are shared with Dental
  const conv = (e: unknown): never => { if (e instanceof VfError) throw new DomainError(e.code as never, e.message); throw e; };
  const client = () => { try { return payClientOf(d.payClient)(); } catch (e) { return conv(e); } };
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
    // a Kiorly Pay payment link: its intent exists up front, so the callbacks name an intent recorded here; a replay of the key returns the same link;
    // the checkout host is checked against PAY_REDIRECT_HOSTS (Kiorly Pay threat 5)
    const started = await startPaymentLink(client(), { orgId: p.orgId, merchantId: plan.merchantId, subject: { type: "radiology_booking", id: bookingId }, amountMinor: plan.due, currency: plan.currency, idempotencyKey: payKey("rad", bookingId, purpose, plan.paid) }).catch(conv);
    const intent = { id: started.intentId, status: started.status }; const checkoutUrl = started.checkoutUrl;
    return db.tenant(p.orgId, async (c) => {
      await recordIntent(c, { orgId: p.orgId, intentId: intent.id, subjectType: "radiology_booking", subjectId: bookingId, purpose, model: plan.model, merchantId: plan.merchantId, amountMinor: plan.due, currency: plan.currency, status: intent.status, checkoutUrl, by: p.userId, now: d.now() });
      await audit(c, p.orgId, p.userId, "ONLINE_PAYMENT_STARTED", "booking", bookingId, { intentId: intent.id, purpose, model: plan.model, amountMinor: plan.due });
      return view((await c.query("select * from online_payments where org_id=$1 and intent_id=$2", [p.orgId, intent.id])).rows[0], false);
    });
  }
  const view = (r: Record<string, unknown>, replayed: boolean) => ({ intentId: r.intent_id, purpose: r.purpose, model: r.model, amountMinor: Number(r.amount_minor), currency: r.currency, status: r.status, capturedMinor: Number(r.captured_minor), refundedMinor: Number(r.refunded_minor), payUrl: r.checkout_url ?? null, replayed });

  async function list(p: Principal, bookingId: string) {
    requirePermission(p, "radiology.register");
    return db.tenant(p.orgId, async (c) => (await paymentsWithRefunds(c, p.orgId, "radiology_booking", bookingId)).map((x) => ({ ...x, replayed: false })));
  }

  /** Requests a refund of a captured online payment. Money is posted only when the refund's own SUCCEEDED event arrives. */
  async function refund(p: Principal, bookingId: string, intentId: string, i: { amountMinor?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.finance.view");
    const amount = Number(i.amountMinor); const reason = typeof i.reason === "string" ? i.reason.trim() : "";
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new DomainError("INVALID_INPUT", "amountMinor must be a positive whole number of minor units");
    if (reason.length < 3) throw new DomainError("REASON_REQUIRED", "a refund needs a reason");
    // no flag check: with radiology.kiorly_pay off, payments already made stay serviceable (contracts 1.50.0), so their refunds still go through Kiorly Pay
    const chk = await db.tenant(p.orgId, (c) => refundCheck(c, { orgId: p.orgId, intentId, subjectType: "radiology_booking", subjectId: bookingId, amountMinor: amount, reason, lock: true })).catch(conv);
    // keyed by intent, so a retry of the same refund reuses its approval
    await db.tenant(p.orgId, (c) => useRefundApproval(c, p.orgId, bookingId, amount, `online-refund:${intentId}:${chk.n}`, d.now()));
    const rf = await requestRefund(client(), { orgId: p.orgId, intentId, amountMinor: amount, label: "booking refund", idempotencyKey: payKey("rad", "refund", intentId, chk.n) }).catch(conv);
    return db.tenant(p.orgId, async (c) => {
      const out = await recordRefundRequest(c, { orgId: p.orgId, refundId: rf.refundId, intentId, amountMinor: amount, reason: chk.reason, now: d.now() });
      await audit(c, p.orgId, p.userId, "ONLINE_REFUND_REQUESTED", "booking", bookingId, { intentId, refundId: rf.refundId, amountMinor: amount, reason: chk.reason });
      return out;
    });
  }

  /** On booking cancellation: open intents that took no money are cancelled at the gateway (best effort; a late success still arrives as a callback). */
  async function cancelOpen(orgId: string, bookingId: string) { await cancelOpenIntents(d.payClient, db, { orgId, subjectType: "radiology_booking", subjectId: bookingId, keyPrefix: "rad" }); }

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
