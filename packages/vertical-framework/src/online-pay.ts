/**
 * Kiorly Pay online payments for a vertical (WS5, mandate sections 18, 32, 33): the product side of the WS2 product payment API.
 *
 * The product never moves money and never trusts a redirect: an intent is created through the signed product API (the app injects the
 * @kiorly/pay-contract client), and its state changes ONLY when the platform's signed product callback arrives (contract events
 * PaymentIntentStatusChanged and PaymentRefundStatusChanged, @kiorly/contracts 1.46+, signWebhook with the product's callback secret).
 *
 * Correctness rules enforced here, each covered by the apps' tests:
 *  - every callback is authenticated (any of the configured secrets, so a rotation does not drop events) and applied at most once (event id);
 *  - per intent and per refund, an event with a sequence at or below the last applied one never overwrites newer state (delivery order is not guaranteed);
 *  - money is posted from deltas only: a capture posts capturedMinor minus what was already posted; a refund posts once, when ITS event says SUCCEEDED;
 *  - the operating model (STANDALONE = model A, MARKETPLACE = model B) is fixed when the intent is created and never changes;
 *  - nothing clinical is sent: the subject is the product's own id, metadata carries only the purpose.
 * Structural types only (this layer imports nothing outside itself).
 *
 * Table contract (each app's migration): online_payments, online_refunds, pay_callback_events (see the apps' migrations).
 */
import { DomainError } from "./errors.ts";
import type { SqlClient, SqlDb } from "./inbox-store.ts";

export type OperatingModel = "STANDALONE" | "MARKETPLACE";
export type IntentStatus = "REQUIRES_METHOD" | "REQUIRES_ACTION" | "PROCESSING" | "AUTHORIZED" | "SUCCEEDED" | "PARTIALLY_REFUNDED" | "REFUNDED" | "CANCELED" | "FAILED" | "UNKNOWN";
const INTENT_STATUSES: readonly string[] = ["REQUIRES_METHOD", "REQUIRES_ACTION", "PROCESSING", "AUTHORIZED", "SUCCEEDED", "PARTIALLY_REFUNDED", "REFUNDED", "CANCELED", "FAILED", "UNKNOWN"];
export const FINAL_INTENT: readonly IntentStatus[] = ["SUCCEEDED", "PARTIALLY_REFUNDED", "REFUNDED", "CANCELED", "FAILED"];

/** The subset of the @kiorly/pay-contract product client a vertical uses (structural, so this layer does not import it). */
export interface PayClientPort {
  createIntent(x: { merchantRef: { orgId: string; merchantId?: string }; subject: { type: string; id: string }; amount: { amountMinor: number; currency: string }; captureMode?: "AUTO" | "MANUAL"; method?: string; country?: string; channel?: "web" | "ios" | "android" | "pos"; returnUrl?: string; metadata?: Record<string, string> }, c?: { idempotencyKey?: string }): Promise<{ id: string; status: string; nextAction?: ({ type: string; url?: string } & Record<string, unknown>) | null }>;
  /** Pay link (kiorly-marketplace c4f93d02, pay-contract 1.3.0 body: merchantRef, subject, amount, method, expiresInSec only): the link's intent is created up front (REQUIRES_METHOD); the server returns its id as `intentId` (read with linkIntentId), so every callback names an intent the product recorded. */
  createPaymentLink(x: { merchantRef: { orgId: string; merchantId?: string }; subject: { type: string; id: string }; amount: { amountMinor: number; currency: string }; method?: "card" | "wallet"; expiresInSec?: number }, c?: { idempotencyKey?: string }): Promise<{ id: string; url: string | null; qr: { kind: string; content: string }; expiresAt: string; status: string }>;
  getIntent(id: string, orgId: string): Promise<{ id: string; status: string }>;
  cancelIntent(id: string, x: { orgId: string }, c?: { idempotencyKey?: string }): Promise<{ id: string; status: string }>;
  createRefund(intentId: string, x: { orgId: string; amountMinor?: number; reason: string }, c?: { idempotencyKey?: string }): Promise<{ id: string; status: string; amountMinor: number }>;
}
/** Verifies a callback signature (the app passes @kiorly/contracts verifyWebhook). */
export type CallbackVerifier = (i: { secret: string; body: string; timestamp: string; signature: string }) => { ok: boolean };

export interface OnlinePaymentRow { org_id: string; intent_id: string; subject_type: string; subject_id: string; purpose: string; model: OperatingModel; merchant_id: string; amount_minor: string | number; currency: string; status: string; captured_minor: string | number; refunded_minor: string | number; last_sequence: number }
export interface OnlineRefundRow { org_id: string; refund_id: string; intent_id: string; amount_minor: string | number; status: string; last_sequence: number }

/** What the product does with money the gateway confirmed, inside the callback's transaction (post to its ledger, move its own records). */
export interface OnlinePayHooks<Tx> {
  onCaptured(c: Tx, row: OnlinePaymentRow, deltaMinor: number, intentId: string): Promise<void>;
  onRefundSucceeded(c: Tx, row: OnlinePaymentRow, refund: { refundId: string; amountMinor: number }): Promise<void>;
  onStatus?(c: Tx, row: OnlinePaymentRow, status: IntentStatus): Promise<void>;
}

export type CallbackOutcome = "APPLIED" | "DUPLICATE" | "STALE" | "UNKNOWN_INTENT";
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const str = (v: unknown, n = 120): v is string => typeof v === "string" && v.length > 0 && v.length <= n;

/**
 * Receives one signed product callback. `product` is the contract product code (RADIOLOGY, DENTAL); an event for another product is refused.
 * Returns the outcome; throws DomainError UNAUTHENTICATED (bad or missing signature) or BAD_REQUEST (not a contract event).
 */
export type Fail = (code: string, message: string) => Error;
const kvfFail: Fail = (code, message) => new DomainError(code, message);
export async function receivePayCallback<Tx extends SqlClient>(db: SqlDb<Tx>, o: { product: string; secrets: string[]; verify: CallbackVerifier; now: () => string; hooks: OnlinePayHooks<Tx>; /** the product's own error type, so its HTTP layer maps refusals to 4xx */ fail?: Fail },
  req: { body: string; headers: Record<string, string | string[] | undefined> }): Promise<{ outcome: CallbackOutcome; eventId?: string }> {
  const fail = o.fail ?? kvfFail;
  const h = (k: string) => { const v = req.headers[k]; return Array.isArray(v) ? v[0] ?? "" : v ?? ""; };
  const timestamp = h("x-kiorly-timestamp"), signature = h("x-kiorly-signature");
  if (!o.secrets.length || !timestamp || !signature || !o.secrets.some((secret) => o.verify({ secret, body: req.body, timestamp, signature }).ok)) throw fail("UNAUTHENTICATED", "the payment callback signature does not verify");
  let env: { eventId?: unknown; type?: unknown; data?: Record<string, unknown> };
  try { env = JSON.parse(req.body); } catch { throw fail("BAD_REQUEST", "the payment callback is not JSON"); }
  const d = env.data ?? {}; const mr = (d.merchantRef ?? {}) as { product?: unknown; orgId?: unknown };
  if (!str(env.eventId, 200) || (env.type !== "PaymentIntentStatusChanged" && env.type !== "PaymentRefundStatusChanged") || !str(d.intentId) || !isInt(d.sequence) || !str(mr.orgId)) throw fail("BAD_REQUEST", "not a Kiorly Pay product event");
  if (mr.product !== o.product) throw fail("FORBIDDEN", "the event is for another product");
  const orgId = mr.orgId as string; const eventId = env.eventId as string; const intentId = d.intentId as string; const seq = d.sequence as number;
  return db.tenant(orgId, async (c) => {
    const fresh = (await c.query("insert into pay_callback_events(event_id, org_id, type, intent_id, received_at) values($1,$2,$3,$4,$5) on conflict do nothing", [eventId, orgId, env.type, intentId, o.now()])).rowCount;
    if (!fresh) return { outcome: "DUPLICATE" as const, eventId };
    const row = (await c.query("select * from online_payments where org_id=$1 and intent_id=$2 for update", [orgId, intentId])).rows[0] as OnlinePaymentRow | undefined;
    if (!row) return { outcome: "UNKNOWN_INTENT" as const, eventId }; // recorded (never re-applied); an intent this product did not create
    if (env.type === "PaymentIntentStatusChanged") {
      if (!INTENT_STATUSES.includes(String(d.status)) || !isInt(d.capturedMinor) || !isInt(d.refundedMinor)) throw fail("BAD_REQUEST", "intent event fields are missing");
      if (d.currency !== row.currency || Number(d.amountMinor) !== Number(row.amount_minor)) throw fail("BAD_REQUEST", "the event does not match the intent this product created");
      // money first: a capture is posted from the delta even when the status part of a late event is stale (captured amounts only grow)
      const delta = (d.capturedMinor as number) - Number(row.captured_minor);
      if (delta > 0) { await o.hooks.onCaptured(c, row, delta, intentId); await c.query("update online_payments set captured_minor=$3 where org_id=$1 and intent_id=$2", [orgId, intentId, d.capturedMinor]); }
      if (seq <= row.last_sequence) return { outcome: delta > 0 ? "APPLIED" as const : "STALE" as const, eventId };
      await c.query("update online_payments set status=$3, refunded_minor=greatest(refunded_minor,$4), last_sequence=$5, updated_at=$6 where org_id=$1 and intent_id=$2", [orgId, intentId, d.status, d.refundedMinor, seq, o.now()]);
      await o.hooks.onStatus?.(c, { ...row, status: String(d.status) }, d.status as IntentStatus);
      return { outcome: "APPLIED" as const, eventId };
    }
    // refund event
    if (!str(d.refundId) || !isInt(d.amountMinor) || !["REQUESTED", "SUCCEEDED", "FAILED"].includes(String(d.status))) throw fail("BAD_REQUEST", "refund event fields are missing");
    const refundId = d.refundId as string;
    let r = (await c.query("select * from online_refunds where org_id=$1 and refund_id=$2 for update", [orgId, refundId])).rows[0] as OnlineRefundRow | undefined;
    if (!r) { // a refund started elsewhere (the ops console): recorded so the money still mirrors the gateway
      await c.query("insert into online_refunds(org_id, refund_id, intent_id, amount_minor, status, reason, last_sequence, created_at) values($1,$2,$3,$4,'REQUESTED','gateway',0,$5)", [orgId, refundId, intentId, d.amountMinor, o.now()]);
      r = { org_id: orgId, refund_id: refundId, intent_id: intentId, amount_minor: d.amountMinor as number, status: "REQUESTED", last_sequence: 0 };
    }
    if (seq <= r.last_sequence || r.status === "SUCCEEDED") return { outcome: "STALE" as const, eventId }; // a succeeded refund is final: posted once
    await c.query("update online_refunds set status=$3, last_sequence=$4 where org_id=$1 and refund_id=$2", [orgId, refundId, d.status, seq]);
    if (d.status === "SUCCEEDED") {
      if (Number(row.refunded_minor) + (d.amountMinor as number) > Number(row.captured_minor) && Number(row.captured_minor) > 0) throw fail("BAD_REQUEST", "a refund larger than the captured amount");
      await o.hooks.onRefundSucceeded(c, row, { refundId, amountMinor: d.amountMinor as number });
    }
    return { outcome: "APPLIED" as const, eventId };
  });
}

/** The intent behind a payment link: the platform returns it as `intentId` on create and read (kiorly-marketplace c4f93d02); null when absent (then nothing is recorded). */
export const linkIntentId = (link: unknown): string | null => { const v = (link as { intentId?: unknown })?.intentId; return typeof v === "string" && v.length > 0 && v.length <= 120 ? v : null; };

/** Records the intent this product just created (call AFTER the API answered, outside any provider call; a retry with the same key returns the same intent). */
export async function recordIntent(c: SqlClient, i: { orgId: string; intentId: string; subjectType: string; subjectId: string; purpose: string; model: OperatingModel; merchantId: string; amountMinor: number; currency: string; status: string; checkoutUrl?: string | null; by: string; now: string }) {
  await c.query(`insert into online_payments(org_id, intent_id, subject_type, subject_id, purpose, model, merchant_id, amount_minor, currency, status, captured_minor, refunded_minor, last_sequence, checkout_url, created_by, created_at, updated_at)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,0,0,$11,$12,$13,$13) on conflict (org_id, intent_id) do nothing`,
    [i.orgId, i.intentId, i.subjectType, i.subjectId, i.purpose, i.model, i.merchantId, i.amountMinor, i.currency, i.status, i.checkoutUrl ?? null, i.by, i.now]);
}

/** Per-organisation configuration (config key `online_payments`): the platform merchants of each operating model, kept apart. */
export interface OnlinePayOrgConfig { standaloneMerchantId?: string; marketplaceMerchantId?: string; country?: string; currency?: string }
export function merchantFor(cfg: OnlinePayOrgConfig | undefined, model: OperatingModel, fail: Fail = kvfFail): string {
  const id = model === "MARKETPLACE" ? cfg?.marketplaceMerchantId : cfg?.standaloneMerchantId;
  if (!id) throw fail("ONLINE_PAY_NOT_CONFIGURED", `no ${model === "MARKETPLACE" ? "marketplace (model B)" : "standalone (model A)"} merchant is configured for this organisation`);
  return id;
}
