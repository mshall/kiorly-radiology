/** An appeal disputes the payer's answer: it is recorded and tracked here and never changes an amount by itself. */
export const APPEALABLE = ["REJECTED", "PARTIALLY_APPROVED"];
/** Insurance work queues (V4.3 §34): what a claims desk has to act on. Pure over claim and pre-authorisation records; amounts are minor units. */
export interface QueueClaim { claimId: string; payerRef: string; currency: string; status: string; totalMinor: number; approvedMinor?: number | null; paidMinor?: number | null; since: string }
export interface QueuePreauth { id: string; payerRef: string; status: string; since: string }
export interface QueueEntry { id: string; payerRef: string; status: string; since: string; ageDays: number; currency?: string; openMinor?: number }
export const QUEUES = ["toSubmit", "awaitingPayer", "approvalsPending", "denied", "settlementExceptions", "overdue", "appealsOpen"] as const;
export type QueueName = (typeof QUEUES)[number];
/** Days after the payer's approval before unpaid money counts as overdue. */
export const OVERDUE_DAYS = 30;

export function workQueues(claims: readonly QueueClaim[], preauths: readonly QueuePreauth[], today: string, appeals: readonly QueuePreauth[] = []) {
  const age = (since: string) => Math.max(0, Math.floor((Date.parse(today) - Date.parse(since.slice(0, 10))) / 86_400_000));
  const queues = Object.fromEntries(QUEUES.map((q) => [q, [] as QueueEntry[]])) as Record<QueueName, QueueEntry[]>;
  for (const c of claims) {
    const approved = c.approvedMinor ?? 0, paid = c.paidMinor ?? 0;
    const entry = (openMinor: number): QueueEntry => ({ id: c.claimId, payerRef: c.payerRef, status: c.status, since: c.since.slice(0, 10), ageDays: age(c.since), currency: c.currency, openMinor });
    if (c.status === "DRAFT") queues.toSubmit.push(entry(c.totalMinor));
    else if (c.status === "SUBMITTED" || c.status === "IN_REVIEW") queues.awaitingPayer.push(entry(c.totalMinor));
    else if (c.status === "REJECTED") queues.denied.push(entry(c.totalMinor));
    else if (c.status === "APPROVED" || c.status === "PARTIALLY_APPROVED") {
      if (paid > 0 && paid < approved) queues.settlementExceptions.push(entry(approved - paid));
      if (approved > paid && age(c.since) > OVERDUE_DAYS) queues.overdue.push(entry(approved - paid));
    }
  }
  for (const p of preauths) if (p.status === "DRAFT" || p.status === "SUBMITTED" || p.status === "IN_REVIEW") queues.approvalsPending.push({ id: p.id, payerRef: p.payerRef, status: p.status, since: p.since.slice(0, 10), ageDays: age(p.since) });
  // an appeal lodged with the payer and not yet answered
  for (const a of appeals) queues.appealsOpen.push({ id: a.id, payerRef: a.payerRef, status: a.status, since: a.since.slice(0, 10), ageDays: age(a.since) });
  const summary = QUEUES.map((name) => {
    queues[name].sort((a, b) => b.ageDays - a.ageDays);
    const openMinor: Record<string, number> = {};
    for (const e of queues[name]) if (e.currency) openMinor[e.currency] = (openMinor[e.currency] ?? 0) + (e.openMinor ?? 0);
    return { name, count: queues[name].length, openMinor };
  });
  return { asOf: today, summary, queues };
}
