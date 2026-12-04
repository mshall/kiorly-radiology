/**
 * S24 merge (KVF 1.8): the Kiorly Pay glue Radiology and Dental each wrote around the shared online-pay pieces (receivePayCallback, recordIntent):
 * the configured client, the error mapping, starting a pay link (its intent exists up front; the redirect host is checked), the refund check and request
 * (never more than captured, counting refunds already requested), the list with refunds, and cancelling the open intents of a subject (a cancelled booking).
 * Each product keeps its subject (Radiology a booking, Dental an invoice), its amount rules, its flag and its patient flow. Nothing clinical travels:
 * the subject is an id, the refund reason sent to the gateway is a fixed label. Messages carry gateway codes only, never secrets or payloads.
 */
import { DomainError } from "./errors.ts";
import type { SqlClient, SqlDb } from "./inbox-store.ts";
import { FINAL_INTENT, linkIntentId } from "./online-pay.ts";
import type { PayClientPort } from "./online-pay.ts";
import { payRedirectAllowed } from "./pay-redirect-allowlist.ts";

/** The configured Kiorly Pay client, or PAY_NOT_CONFIGURED. */
export function payClientOf(client: PayClientPort | null | undefined): () => PayClientPort {
  return () => { if (!client) throw new DomainError("PAY_NOT_CONFIGURED", "online payment is not configured for this deployment"); return client; };
}
/** A gateway refusal (4xx with a code) becomes PAY_<code>; anything else is PAY_UNAVAILABLE (nothing was charged). */
export function payError(e: unknown): never {
  const s = e as { status?: number; body?: { code?: unknown } };
  if (typeof s?.status === "number" && s.status < 500 && typeof s.body?.code === "string" && /^[A-Z0-9_]{1,60}$/.test(s.body.code)) throw new DomainError(`PAY_${s.body.code}`, `Kiorly Pay refused the request (${s.body.code})`);
  throw new DomainError("PAY_UNAVAILABLE", "Kiorly Pay could not be reached; nothing was charged");
}
/** Idempotency keys for the gateway: safe characters, at most 120. */
export const payKey = (...parts: (string | number)[]) => parts.join(".").replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 120);

/**
 * Starts a Kiorly Pay payment link for a subject. The provider call happens outside any database transaction; the caller records the returned intent
 * (recordIntent) afterwards. Refuses an answer without the link's intent id, and a checkout on a host that is not allowed (Kiorly Pay threat 5).
 */
export async function startPaymentLink(client: PayClientPort, i: { orgId: string; merchantId: string; subject: { type: string; id: string }; amountMinor: number; currency: string; idempotencyKey: string; expiresInSec?: number }): Promise<{ intentId: string; checkoutUrl: string; status: "REQUIRES_METHOD" }> {
  if (!Number.isSafeInteger(i.amountMinor) || i.amountMinor <= 0) throw new DomainError("NOTHING_DUE", "nothing is left to pay");
  let link: Awaited<ReturnType<PayClientPort["createPaymentLink"]>>;
  try { link = await client.createPaymentLink({ merchantRef: { orgId: i.orgId, merchantId: i.merchantId }, subject: i.subject, amount: { amountMinor: i.amountMinor, currency: i.currency }, expiresInSec: i.expiresInSec ?? 72 * 3600 }, { idempotencyKey: i.idempotencyKey }); }
  catch (e) { return payError(e); }
  const intentId = linkIntentId(link);
  if (!intentId) throw new DomainError("PAY_UNAVAILABLE", "Kiorly Pay answered without the link's payment id; nothing was recorded");
  const url = (link as { url?: unknown }).url;
  if (typeof url !== "string" || !payRedirectAllowed(url)) throw new DomainError("CHECKOUT_HOST_NOT_ALLOWED", "Kiorly Pay returned a checkout on a host that is not allowed; set PAY_REDIRECT_HOSTS");
  return { intentId, checkoutUrl: url, status: "REQUIRES_METHOD" };
}

export interface RefundCheckCodes { badInput?: string; tooLarge?: string; notFound?: string }
/**
 * Inside a transaction: the captured payment of this subject, the requested amount (a positive whole number of minor units, at most what was captured minus
 * refunds already requested) and a reason (3+ characters). Returns the sequence number for the gateway's idempotency key. No flag check: payments already
 * made stay serviceable when the product's Kiorly Pay flag is off (contracts 1.50.0).
 */
export async function refundCheck(c: SqlClient, i: { orgId: string; intentId: string; subjectType: string; subjectId: string; amountMinor: unknown; reason: unknown; lock?: boolean }, codes: RefundCheckCodes = {}): Promise<{ intentId: string; amountMinor: number; n: number; reason: string }> {
  const r = (await c.query(`select intent_id, captured_minor from online_payments where org_id=$1 and intent_id=$2 and subject_type=$3 and subject_id=$4${i.lock ? " for update" : ""}`, [i.orgId, i.intentId, i.subjectType, i.subjectId])).rows[0];
  if (!r) throw new DomainError(codes.notFound ?? "NOT_FOUND", "online payment");
  const amount = Number(i.amountMinor); if (!Number.isSafeInteger(amount) || amount <= 0) throw new DomainError(codes.badInput ?? "INVALID_INPUT", "amountMinor must be a positive whole number of minor units");
  const reason = typeof i.reason === "string" ? i.reason.trim() : ""; if (reason.length < 3) throw new DomainError("REASON_REQUIRED", "a refund needs a reason");
  const pending = (await c.query("select coalesce(sum(amount_minor),0)::bigint s, count(*)::int n from online_refunds where org_id=$1 and intent_id=$2 and status <> 'FAILED'", [i.orgId, i.intentId])).rows[0];
  if (Number(pending?.s ?? 0) + amount > Number(r.captured_minor)) throw new DomainError(codes.tooLarge ?? "REFUND_EXCEEDS_PAID", "the refund is more than was captured (including refunds already requested)");
  return { intentId: String(r.intent_id), amountMinor: amount, n: Number(pending?.n ?? 0) + 1, reason: reason.slice(0, 300) };
}
/** Asks the gateway for the refund (outside a transaction). The reason sent is a fixed label; the operator's reason stays in the product. */
export async function requestRefund(client: PayClientPort, i: { orgId: string; intentId: string; amountMinor: number; label: string; idempotencyKey: string }): Promise<{ refundId: string }> {
  try { const rf = await client.createRefund(i.intentId, { orgId: i.orgId, amountMinor: i.amountMinor, reason: i.label }, { idempotencyKey: i.idempotencyKey }); return { refundId: rf.id }; }
  catch (e) { return payError(e); }
}
/** Records a requested refund (REQUESTED until its own SUCCEEDED event); repeated records are ignored. */
export async function recordRefundRequest(c: SqlClient, i: { orgId: string; refundId: string; intentId: string; amountMinor: number; reason: string; now: string }): Promise<{ refundId: string; amountMinor: number; status: "REQUESTED" }> {
  await c.query("insert into online_refunds(org_id, refund_id, intent_id, amount_minor, status, reason, last_sequence, created_at) values($1,$2,$3,$4,'REQUESTED',$5,0,$6) on conflict (org_id, refund_id) do nothing", [i.orgId, i.refundId, i.intentId, i.amountMinor, i.reason.slice(0, 300), i.now]);
  return { refundId: i.refundId, amountMinor: i.amountMinor, status: "REQUESTED" };
}

export interface PaymentView { intentId: string; purpose: string; model: string; amountMinor: number; currency: string; status: string; capturedMinor: number; refundedMinor: number; payUrl: string | null }
export const paymentView = (r: Record<string, unknown>): PaymentView => ({ intentId: String(r.intent_id), purpose: String(r.purpose), model: String(r.model), amountMinor: Number(r.amount_minor), currency: String(r.currency), status: String(r.status), capturedMinor: Number(r.captured_minor), refundedMinor: Number(r.refunded_minor), payUrl: (r.checkout_url as string | null | undefined) ?? null });
/** A subject's online payments, oldest first, each with its refunds. */
export async function paymentsWithRefunds(c: SqlClient, orgId: string, subjectType: string, subjectId: string) {
  const rows = (await c.query("select * from online_payments where org_id=$1 and subject_type=$2 and subject_id=$3 order by created_at", [orgId, subjectType, subjectId])).rows;
  const refunds = rows.length ? (await c.query("select refund_id, intent_id, amount_minor, status from online_refunds where org_id=$1 and intent_id = any($2) order by created_at", [orgId, rows.map((r) => r.intent_id)])).rows : [];
  return rows.map((r) => ({ ...paymentView(r), refunds: refunds.filter((f) => f.intent_id === r.intent_id).map((f) => ({ refundId: String(f.refund_id), amountMinor: Number(f.amount_minor), status: String(f.status) })) }));
}
/**
 * Cancels, best effort, the open intents of a subject that took no money (e.g. a cancelled booking). A gateway refusal (already paid or gone) is ignored:
 * a late success still arrives as a signed callback. Returns how many cancellations were asked.
 */
export async function cancelOpenIntents<Tx extends SqlClient>(client: PayClientPort | null | undefined, db: SqlDb<Tx>, i: { orgId: string; subjectType: string; subjectId: string; keyPrefix: string }): Promise<number> {
  if (!client) return 0;
  const rows = await db.tenant(i.orgId, async (c) => (await c.query("select intent_id from online_payments where org_id=$1 and subject_type=$2 and subject_id=$3 and captured_minor = 0 and status <> all($4)", [i.orgId, i.subjectType, i.subjectId, FINAL_INTENT])).rows);
  for (const r of rows) { try { await client.cancelIntent(String(r.intent_id), { orgId: i.orgId }, { idempotencyKey: payKey(i.keyPrefix, "cancel", String(r.intent_id)) }); } catch { /* the callback tells the truth */ } }
  return rows.length;
}
