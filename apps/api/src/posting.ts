/**
 * ADR-113 posting map: journal entries derived from a product's own authoritative records. Nothing is stored and there is no second ledger.
 * Management accounting only. Revenue is recognised on delivery; money before delivery is a deposit; entries are in integer minor units and balance.
 * Nothing before the cut-over date is posted: earlier periods keep their old definition and opening balances are not computed here.
 * Tax amounts are carried exactly as recorded on the document, in their own account; no tax treatment is decided.
 */
export type Account =
  | "PATIENT_RECEIVABLE" | "PAYER_RECEIVABLE" | "REVENUE" | "RECORDED_TAX" | "CASH" | "BANK" | "CUSTOMER_DEPOSITS" | "UNALLOCATED_RECEIPTS"
  | "ADJUSTMENTS" | "REFUNDS_AND_RETURNS" | "REFUNDS_PAYABLE";
export type Debtor = "PATIENT" | "PAYER";

/** One billed document (invoice or sale) and what happened to it. `at` values are local calendar days (YYYY-MM-DD). */
export interface Billed {
  ref: string;
  currency: string;
  /** null until the service is delivered (report released, goods handed over). */
  deliveredOn: string | null;
  /** Owed by each debtor, tax included. */
  patientMinor: number;
  payerMinor: number;
  taxMinor: number;
  /** A cancelled document: delivery entries are reversed on this day. */
  voidedOn?: string | null;
  collections: Array<{ ref: string; on: string; debtor: Debtor; account: "CASH" | "BANK"; amountMinor: number }>;
  /** Amounts settled without money (a redeemed benefit): they reduce what the patient owes and revenue. */
  adjustments?: Array<{ ref: string; on: string; debtor: Debtor; amountMinor: number }>;
  refunds?: Array<{ ref: string; on: string; account: "CASH" | "BANK" | "PATIENT_RECEIVABLE"; amountMinor: number; requestedBy: string | null; approvedBy: string | null }>;
}

/** Money received against what a debtor owes that is not tied to one document (an account repayment). A negative amount is money given back. */
export interface Settlement { ref: string; on: string; currency: string; debtor: Debtor; account: "CASH" | "BANK"; amountMinor: number }

export interface Line { account: Account; debitMinor: number; creditMinor: number }
export interface Entry { key: string; on: string; currency: string; event: string; sourceRef: string; lines: Line[] }
export interface ControlException { ref: string; code: "REFUND_WITHOUT_SECOND_PERSON" }

const dr = (account: Account, minor: number): Line => ({ account, debitMinor: minor, creditMinor: 0 });
const cr = (account: Account, minor: number): Line => ({ account, debitMinor: 0, creditMinor: minor });
const receivable = (d: Debtor): Account => (d === "PAYER" ? "PAYER_RECEIVABLE" : "PATIENT_RECEIVABLE");

function entriesFor(doc: Billed): Entry[] {
  const out: Entry[] = [];
  const post = (event: string, sourceRef: string, on: string, lines: Line[]) => {
    const used = lines.filter((l) => l.debitMinor || l.creditMinor);
    if (used.some((l) => !Number.isSafeInteger(l.debitMinor) || !Number.isSafeInteger(l.creditMinor) || l.debitMinor < 0 || l.creditMinor < 0)) throw new RangeError(`invalid amount on ${sourceRef}`);
    if (used.reduce((a, l) => a + l.debitMinor - l.creditMinor, 0) !== 0) throw new RangeError(`unbalanced entry for ${sourceRef}`);
    if (used.length) out.push({ key: `${event}:${sourceRef}`, on, currency: doc.currency, event, sourceRef, lines: used });
  };
  const total = doc.patientMinor + doc.payerMinor;
  const open: Record<Debtor, number> = { PATIENT: 0, PAYER: 0 };
  let deposit = 0, delivered = false;
  const deliver = (on: string) => {
    delivered = true;
    post("DELIVERY", doc.ref, on, [dr("PATIENT_RECEIVABLE", doc.patientMinor), dr("PAYER_RECEIVABLE", doc.payerMinor), cr("REVENUE", total - doc.taxMinor), cr("RECORDED_TAX", doc.taxMinor)]);
    open.PATIENT = doc.patientMinor; open.PAYER = doc.payerMinor;
    if (!deposit) return;
    const toPatient = Math.min(deposit, open.PATIENT), toPayer = Math.min(deposit - toPatient, open.PAYER);
    post("DEPOSIT_APPLIED", doc.ref, on, [dr("CUSTOMER_DEPOSITS", deposit), cr("PATIENT_RECEIVABLE", toPatient), cr("PAYER_RECEIVABLE", toPayer), cr("UNALLOCATED_RECEIPTS", deposit - toPatient - toPayer)]);
    open.PATIENT -= toPatient; open.PAYER -= toPayer; deposit = 0;
  };
  type Step = { on: string; rank: number; run: () => void };
  const steps: Step[] = [];
  if (doc.deliveredOn) steps.push({ on: doc.deliveredOn, rank: 1, run: () => deliver(doc.deliveredOn!) });
  for (const c of doc.collections) steps.push({ on: c.on, rank: c.on === doc.deliveredOn ? 2 : 0, run: () => {
    if (!delivered) { deposit += c.amountMinor; post("DEPOSIT", c.ref, c.on, [dr(c.account, c.amountMinor), cr("CUSTOMER_DEPOSITS", c.amountMinor)]); return; }
    const settles = Math.min(c.amountMinor, open[c.debtor]);
    open[c.debtor] -= settles;
    post("COLLECTION", c.ref, c.on, [dr(c.account, c.amountMinor), cr(receivable(c.debtor), settles), cr("UNALLOCATED_RECEIPTS", c.amountMinor - settles)]);
  } });
  for (const a of doc.adjustments ?? []) steps.push({ on: a.on, rank: 3, run: () => {
    if (!delivered) return;
    open[a.debtor] -= Math.min(a.amountMinor, open[a.debtor]);
    post("ADJUSTMENT", a.ref, a.on, [dr("ADJUSTMENTS", a.amountMinor), cr(receivable(a.debtor), a.amountMinor)]);
  } });
  for (const r of doc.refunds ?? []) steps.push({ on: r.on, rank: 4, run: () => {
    if (!delivered) { deposit -= r.amountMinor; post("DEPOSIT_RETURNED", r.ref, r.on, [dr("CUSTOMER_DEPOSITS", r.amountMinor), cr(r.account, r.amountMinor)]); return; }
    post("REFUND_APPROVED", r.ref, r.on, [dr("REFUNDS_AND_RETURNS", r.amountMinor), cr("REFUNDS_PAYABLE", r.amountMinor)]);
    post("REFUND_PAID", r.ref, r.on, [dr("REFUNDS_PAYABLE", r.amountMinor), cr(r.account, r.amountMinor)]);
  } });
  steps.sort((a, b) => a.on.localeCompare(b.on) || a.rank - b.rank).forEach((s) => s.run());
  // a cancelled document takes back everything it posted, including money handed back with the cancellation
  if (doc.voidedOn) for (const e of [...out]) {
    post("REVERSAL", e.key, doc.voidedOn, e.lines.map((l) => ({ account: l.account, debitMinor: l.creditMinor, creditMinor: l.debitMinor })));
  }
  return out;
}

export function buildJournal(docs: readonly Billed[], window: { cutover: string; from: string; to: string }, settlements: readonly Settlement[] = []) {
  if (!/^\d{4}-\d{2}-01$/.test(window.cutover)) throw new RangeError("the cut-over date is the first day of a month");
  const from = window.from > window.cutover ? window.from : window.cutover;
  const inWindow = (on: string) => on >= from && on <= window.to;
  const standalone: Entry[] = settlements.filter((s) => s.amountMinor !== 0).map((s) => {
    const amount = Math.abs(s.amountMinor);
    if (!Number.isSafeInteger(amount)) throw new RangeError(`invalid amount on ${s.ref}`);
    const lines = s.amountMinor > 0 ? [dr(s.account, amount), cr(receivable(s.debtor), amount)] : [dr(receivable(s.debtor), amount), cr(s.account, amount)];
    return { key: `ACCOUNT_SETTLEMENT:${s.ref}`, on: s.on, currency: s.currency, event: "ACCOUNT_SETTLEMENT", sourceRef: s.ref, lines };
  });
  const entries = [...docs.flatMap(entriesFor), ...standalone].filter((e) => inWindow(e.on)).sort((a, b) => a.on.localeCompare(b.on) || a.key.localeCompare(b.key));
  const exceptions: ControlException[] = docs.flatMap((d) => (d.refunds ?? []).filter((r) => inWindow(r.on) && (!r.requestedBy || !r.approvedBy || r.requestedBy === r.approvedBy)).map((r) => ({ ref: r.ref, code: "REFUND_WITHOUT_SECOND_PERSON" as const })));
  const totals: Record<string, Partial<Record<Account, number>>> = {};
  for (const e of entries) for (const l of e.lines) { const t = (totals[e.currency] ??= {}); t[l.account] = (t[l.account] ?? 0) + l.debitMinor - l.creditMinor; }
  return { cutover: window.cutover, from, to: window.to, entries, netDebitByAccountMinor: totals, exceptions };
}
