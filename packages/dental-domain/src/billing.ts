import { DomainError, applyEvent, newTracked } from "@kiorly/vertical-framework";
import type { ApplyOptions, MachineDef, Tracked } from "@kiorly/vertical-framework";
import { procedure } from "./procedures.ts";
import type { TreatmentPlan } from "./treatment-plan.ts";

/**
 * Billing basics. Money is whole minor units. An invoice is a payment record for the patient: this engine never reports to a tax
 * authority and never signs a fiscal document (ADR-011). Clinical work never waits for payment; payment state is derived from receipts.
 */
export type PaymentMethod = "CASH" | "CARD" | "BANK_TRANSFER" | "KIORLY_PAY";
export const PAYMENT_METHODS: readonly PaymentMethod[] = ["CASH", "CARD", "BANK_TRANSFER", "KIORLY_PAY"];
export interface InvoiceLine { id: string; itemId?: string; code: string; qty: number; unitMinor: number; discountMinor: number }
export interface Receipt { id: string; kind: "PAYMENT" | "REFUND"; amountMinor: number; method: PaymentMethod; reference?: string; at: string; by: string; key: string }
export interface Invoice {
  id: string; number: string; patientRef: string; planId?: string; currency: string; lines: InvoiceLine[]; receipts: Receipt[];
  status: "DRAFT" | "ISSUED" | "VOID"; issuedAt?: string; voidReason?: string; createdAt: string; createdBy: string; payerId?: string;
}
export const lineTotal = (l: InvoiceLine) => l.qty * l.unitMinor - l.discountMinor;
export const invoiceTotal = (i: Invoice) => i.lines.reduce((a, l) => a + lineTotal(l), 0);
export const paidNet = (i: Invoice) => i.receipts.reduce((a, r) => a + (r.kind === "PAYMENT" ? r.amountMinor : -r.amountMinor), 0);
export const balance = (i: Invoice) => invoiceTotal(i) - paidNet(i);
export type InvoiceBalanceState = "DRAFT" | "UNPAID" | "PARTIALLY_PAID" | "PAID" | "OVERPAID" | "VOID";
export function invoiceState(i: Invoice): InvoiceBalanceState {
  if (i.status === "VOID") return "VOID"; if (i.status === "DRAFT") return "DRAFT";
  const p = paidNet(i), t = invoiceTotal(i);
  return p <= 0 ? "UNPAID" : p < t ? "PARTIALLY_PAID" : p === t ? "PAID" : "OVERPAID";
}
export function draftInvoice(i: { id: string; number: string; patientRef: string; currency: string; lines: InvoiceLine[]; planId?: string; payerId?: string; at: string; by: string }): Invoice {
  if (!i.lines.length) throw new DomainError("INVOICE_INVALID", "an invoice needs at least one line");
  for (const l of i.lines) {
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > 99) throw new DomainError("INVOICE_INVALID", `${l.id}: quantity 1 to 99`);
    if (!Number.isInteger(l.unitMinor) || l.unitMinor < 0) throw new DomainError("INVOICE_INVALID", `${l.id}: unit price in whole minor units`);
    if (!Number.isInteger(l.discountMinor) || l.discountMinor < 0 || l.discountMinor > l.qty * l.unitMinor) throw new DomainError("INVOICE_INVALID", `${l.id}: discount between zero and the line amount`);
  }
  return { id: i.id, number: i.number, patientRef: i.patientRef, ...(i.planId ? { planId: i.planId } : {}), currency: i.currency, lines: i.lines, receipts: [], status: "DRAFT", createdAt: i.at, createdBy: i.by, ...(i.payerId ? { payerId: i.payerId } : {}) };
}
export function issueInvoice(i: Invoice, at: string): Invoice { if (i.status !== "DRAFT") throw new DomainError("INVALID_TRANSITION", "only a draft is issued"); return { ...i, status: "ISSUED", issuedAt: at }; }
export function voidInvoice(i: Invoice, reason: string): Invoice {
  if (i.status === "VOID") throw new DomainError("INVALID_TRANSITION", "already void");
  if (i.receipts.length) throw new DomainError("HAS_RECEIPTS", "refund every receipt before voiding");
  if (!reason?.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
  return { ...i, status: "VOID", voidReason: reason.trim() };
}
/** Idempotent per receipt key. A payment may not exceed the balance; a refund may not exceed what was paid, nor what was paid by the refund's method. */
export function recordReceipt(i: Invoice, r: Receipt): Invoice {
  if (i.receipts.some((x) => x.key === r.key)) return i;
  if (i.status !== "ISSUED") throw new DomainError("INVALID_TRANSITION", "receipts go on an issued invoice");
  if (!Number.isInteger(r.amountMinor) || r.amountMinor <= 0) throw new DomainError("BAD_REQUEST", "amount must be a positive whole number of minor units");
  if (r.kind === "PAYMENT" && r.amountMinor > balance(i)) throw new DomainError("OVERPAYMENT", "the payment is more than the balance");
  if (r.kind === "REFUND" && r.amountMinor > paidNet(i)) throw new DomainError("REFUND_TOO_LARGE", "the refund is more than was paid");
  if (r.kind === "REFUND") { // money goes back the way it came: never more than this method took for this invoice (Gate D, no negative cash account)
    const byMethod = i.receipts.filter((x) => x.method === r.method).reduce((a, x) => a + (x.kind === "PAYMENT" ? x.amountMinor : -x.amountMinor), 0);
    if (r.amountMinor > byMethod) throw new DomainError("REFUND_TOO_LARGE", `the refund is more than was paid by ${r.method}`);
  }
  return { ...i, receipts: [...i.receipts, r] };
}
/** Lines for plan items: only the organisation's own prices; an item without a price blocks invoicing instead of becoming free. */
export function linesFromPlan(p: TreatmentPlan, itemIds: string[], pricesMinor: Record<string, number>): InvoiceLine[] {
  return itemIds.map((id, n) => {
    const it = p.items.find((x) => x.id === id); if (!it) throw new DomainError("NOT_FOUND", `plan item ${id}`);
    if (it.status === "CANCELLED") throw new DomainError("ITEM_CANCELLED", `${id} is cancelled`);
    const price = pricesMinor[it.procedureCode];
    if (!Number.isInteger(price) || (price as number) < 0) throw new DomainError("PRICE_MISSING", `no price configured for ${it.procedureCode}`);
    return { id: `L${n + 1}`, itemId: id, code: it.procedureCode, qty: 1, unitMinor: price as number, discountMinor: 0 };
  });
}
export const lineLabel = (code: string, locale: "en" | "ar") => { const p = procedure(code); return p ? (locale === "ar" ? p.nameAr : p.nameEn) : code; };

// ---------------------------------------------------------------------------------------------- insurance claims (manual tracking)
export type ClaimState = "DRAFT" | "SUBMITTED" | "APPROVED" | "PARTIALLY_APPROVED" | "DENIED" | "PAID";
export type ClaimEvent = "submit" | "approve" | "approve_part" | "deny" | "resubmit" | "settle";
export const CLAIM_STATES: readonly ClaimState[] = ["DRAFT", "SUBMITTED", "APPROVED", "PARTIALLY_APPROVED", "DENIED", "PAID"];
export const claimMachine: MachineDef<ClaimState, ClaimEvent> = {
  name: "dental-claim", initial: "DRAFT", terminal: ["PAID"],
  transitions: { DRAFT: { submit: "SUBMITTED" }, SUBMITTED: { approve: "APPROVED", approve_part: "PARTIALLY_APPROVED", deny: "DENIED" }, DENIED: { resubmit: "SUBMITTED" }, APPROVED: { settle: "PAID" }, PARTIALLY_APPROVED: { settle: "PAID" } },
};
/** A claim is a record the clinic keeps while it deals with the payer outside Kiorly. No electronic submission exists; see the insurance engine (Phase 1). */
export interface Claim { id: string; invoiceId: string; patientRef: string; payerId: string; memberId: string; policyNo?: string; currency: string; claimedMinor: number; approvedMinor?: number; paidMinor?: number; deniedReason?: string; payerReference?: string; itemIds: string[]; state: Tracked<ClaimState>; createdAt: string }
export function draftClaim(inv: Invoice, c: { id: string; payerId: string; memberId: string; policyNo?: string; amountMinor?: number; at: string }): Claim {
  if (inv.status !== "ISSUED") throw new DomainError("INVALID_TRANSITION", "claims are made from issued invoices");
  const claimed = c.amountMinor ?? invoiceTotal(inv);
  if (!Number.isInteger(claimed) || claimed <= 0 || claimed > invoiceTotal(inv)) throw new DomainError("CLAIM_INVALID", "claimed amount between one and the invoice total");
  if (!c.memberId?.trim()) throw new DomainError("CLAIM_INVALID", "member id of the insured patient is required");
  return { id: c.id, invoiceId: inv.id, patientRef: inv.patientRef, payerId: c.payerId, memberId: c.memberId.trim(), ...(c.policyNo ? { policyNo: c.policyNo } : {}), currency: inv.currency, claimedMinor: claimed, itemIds: inv.lines.flatMap((l) => (l.itemId ? [l.itemId] : [])), state: newTracked(claimMachine, c.id), createdAt: c.at };
}
export function claimEvent(c: Claim, e: ClaimEvent, o: ApplyOptions, d: { approvedMinor?: number; paidMinor?: number; reason?: string; payerReference?: string } = {}): Claim {
  const next = applyEvent(claimMachine, c.state, e, o); if (next.replayed) return c;
  const out: Claim = { ...c, state: next.entity, ...(d.payerReference ? { payerReference: d.payerReference } : {}) };
  if (e === "approve") out.approvedMinor = c.claimedMinor;
  if (e === "approve_part") { if (!Number.isInteger(d.approvedMinor) || (d.approvedMinor as number) <= 0 || (d.approvedMinor as number) >= c.claimedMinor) throw new DomainError("CLAIM_INVALID", "partial approval is between zero and the claimed amount"); out.approvedMinor = d.approvedMinor as number; }
  if (e === "deny") { if (!d.reason?.trim()) throw new DomainError("REASON_REQUIRED", "the payer's reason is required"); out.deniedReason = d.reason.trim(); }
  if (e === "settle") { const paid = d.paidMinor ?? c.approvedMinor; if (!Number.isInteger(paid) || (paid as number) < 0 || (paid as number) > (c.approvedMinor ?? 0)) throw new DomainError("CLAIM_INVALID", "paid amount cannot exceed the approved amount"); out.paidMinor = paid as number; }
  return out;
}

// ---------------------------------------------------------------------------------------------- fee schedule
export interface FeeSchedule { currency: string; pricesMinor: Record<string, number>; externalCodes?: Record<string, string> }
export function validateFeeSchedule(f: FeeSchedule, knownCodes: readonly string[]): string[] {
  const out: string[] = []; if (!/^[A-Z]{3}$/.test(f.currency)) out.push("currency ISO 4217");
  for (const [k, v] of Object.entries(f.pricesMinor)) { if (!knownCodes.includes(k)) out.push(`${k}: not a procedure code`); if (!Number.isInteger(v) || v < 0) out.push(`${k}: price in whole minor units`); }
  for (const [k, v] of Object.entries(f.externalCodes ?? {})) { if (!knownCodes.includes(k)) out.push(`${k}: not a procedure code`); if (typeof v !== "string" || !v.trim() || v.length > 30) out.push(`${k}: external code up to 30 characters`); }
  return out;
}
