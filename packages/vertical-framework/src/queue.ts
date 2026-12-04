/**
 * S23 front-desk queue, QR self check-in and waiting-room display, KVF `queue` (KVF 1.4): the core that Dental `queue.ts` and Radiology `queue.ts`
 * both carried (merge M2). One ticket per visit, numbered per branch per local day; called by priority then arrival, with an aging guard (a routine ticket
 * that has waited `agingMinutes` ranks as urgent, never above the top level). A ticket goes to exactly one station (the product claims it with a
 * compare-and-set). The board shows labels and positions only, never patient data. The queue orders the waiting room; it never gates a clinical step.
 * Self check-in: a signed, short-lived QR token bound to the organisation, branch and visit; scanning it only adds the visit to the queue.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { DomainError } from "./errors.ts";

export type QueueState = "WAITING" | "CALLED" | "IN_PROGRESS" | "DONE" | "NO_SHOW" | "CANCELLED";
export type QueueEvent = "start" | "done" | "no-show" | "cancel" | "release";
/** start / done / no-show / cancel / release (a called patient goes back in line, keeping their place by arrival time). */
export const QUEUE_TRANSITIONS: Readonly<Record<QueueEvent, Readonly<Partial<Record<QueueState, QueueState>>>>> = {
  start: { CALLED: "IN_PROGRESS" }, done: { IN_PROGRESS: "DONE", CALLED: "DONE" }, "no-show": { CALLED: "NO_SHOW", WAITING: "NO_SHOW" }, cancel: { WAITING: "CANCELLED", CALLED: "CANCELLED" }, release: { CALLED: "WAITING" },
};
/** Next state, or INVALID_TRANSITION. */
export function queueNext(state: QueueState, event: QueueEvent): QueueState {
  const to = QUEUE_TRANSITIONS[event]?.[state]; if (!to) throw new DomainError("INVALID_TRANSITION", `${event} is not possible from ${state}`); return to;
}

export interface QueuePolicy<P extends string> { priorities: readonly P[]; urgent: P; routine: P; agingMinutes: number }
/** Dental: EMERGENCY, URGENT, ROUTINE. Radiology: STAT, URGENT, ROUTINE. Both age a routine ticket to urgent after 45 minutes. */
export const DENTAL_QUEUE: QueuePolicy<"EMERGENCY" | "URGENT" | "ROUTINE"> = { priorities: ["EMERGENCY", "URGENT", "ROUTINE"], urgent: "URGENT", routine: "ROUTINE", agingMinutes: 45 };
export const RADIOLOGY_QUEUE: QueuePolicy<"STAT" | "URGENT" | "ROUTINE"> = { priorities: ["STAT", "URGENT", "ROUTINE"], urgent: "URGENT", routine: "ROUTINE", agingMinutes: 45 };

export interface QueueTicketCore<P extends string = string> { id: string; seq: number; priority: P; joinedAt: string; state: QueueState }
export function effectiveRank<P extends string>(policy: QueuePolicy<P>, priority: P, waitedMs: number): number {
  const r = policy.priorities.indexOf(priority); if (r < 0) throw new DomainError("INVALID_INPUT", `priority must be ${policy.priorities.join(", ")}`);
  return priority === policy.routine && waitedMs >= policy.agingMinutes * 60_000 ? policy.priorities.indexOf(policy.urgent) : r;
}
/** Call order of the waiting tickets: effective rank, then arrival, then number. */
export function rankWaiting<P extends string, T extends QueueTicketCore<P>>(policy: QueuePolicy<P>, tickets: readonly T[], now: string): T[] {
  const n = Date.parse(now); const key = (x: T) => [effectiveRank(policy, x.priority, n - Date.parse(x.joinedAt)), Date.parse(x.joinedAt), x.seq] as const;
  return tickets.filter((x) => x.state === "WAITING").sort((a, b) => { const p = key(a), q = key(b); return p[0] - q[0] || p[1] - q[1] || p[2] - q[2]; });
}
/** 1 = next to be called; null when the ticket is not waiting. */
export function queuePosition<P extends string>(policy: QueuePolicy<P>, tickets: readonly QueueTicketCore<P>[], id: string, now: string): number | null {
  const i = rankWaiting(policy, tickets, now).findIndex((x) => x.id === id); return i < 0 ? null : i + 1;
}
/** Ticket label shown on the board: a prefix letter and the day's number ("D-007", "M-012"). */
export const ticketLabel = (prefix: string, seq: number): string => `${(prefix || "X").slice(0, 1).toUpperCase()}-${String(seq).padStart(3, "0")}`;
/** Average service minutes from finished visits (the most recent first), with a default when there is no history. */
export function averageMinutes(durationsMinutes: readonly number[], fallback: number): number {
  const ok = durationsMinutes.filter((d) => Number.isFinite(d) && d > 0).slice(0, 20); if (!ok.length) return fallback;
  return Math.max(1, Math.round(ok.reduce((a, b) => a + b, 0) / ok.length));
}
/** The waiting-room display: who is being seen (labels and stations) and the line with estimates. No names, no patient ids. */
export function queueBoard<P extends string>(policy: QueuePolicy<P>, tickets: readonly (QueueTicketCore<P> & { station?: string | null })[], o: { now: string; prefix: (t: QueueTicketCore<P>) => string; avgMinutes: number }) {
  return {
    now: tickets.filter((x) => x.state === "CALLED" || x.state === "IN_PROGRESS").map((x) => ({ label: ticketLabel(o.prefix(x), x.seq), state: x.state, station: x.station ?? null })),
    waiting: rankWaiting(policy, tickets, o.now).map((x, i) => ({ label: ticketLabel(o.prefix(x), x.seq), position: i + 1, priority: x.priority, estimatedWaitMinutes: i * o.avgMinutes })),
  };
}

/** QR self check-in token: `v1.<base64url payload>.<hmac>`; payload {o: org, b: branch, v: visit, e: expiry seconds}. */
export interface CheckinClaim { orgRef: string; branchRef: string; visitRef: string; expiresAt: string }
const b64 = (s: string) => Buffer.from(s).toString("base64url");
export function checkinToken(secret: string, c: CheckinClaim): string {
  if (!secret || secret.length < 32) throw new DomainError("NOT_CONFIGURED", "self check-in needs a secret of 32 characters or more");
  const body = b64(JSON.stringify({ o: c.orgRef, b: c.branchRef, v: c.visitRef, e: Math.floor(Date.parse(c.expiresAt) / 1000) }));
  return `v1.${body}.${createHmac("sha256", secret).update(`v1.${body}`).digest("base64url")}`;
}
/** Verifies a scanned token for this organisation and branch; the visit it names is checked in by the product (still its own rules: booked today, not cancelled). */
export function readCheckinToken(secret: string, token: string, expect: { orgRef: string; branchRef: string; now: string }): { visitRef: string } {
  const [v, body, sig] = String(token).split(".");
  const want = v === "v1" && body ? createHmac("sha256", secret).update(`v1.${body}`).digest() : null;
  const got = sig ? Buffer.from(sig, "base64url") : Buffer.alloc(0);
  if (!want || got.length !== want.length || !timingSafeEqual(got, want)) throw new DomainError("CHECKIN_INVALID", "this check-in code is not valid");
  let p: { o?: unknown; b?: unknown; v?: unknown; e?: unknown };
  try { p = JSON.parse(Buffer.from(body!, "base64url").toString("utf8")); } catch { throw new DomainError("CHECKIN_INVALID", "this check-in code is not valid"); }
  if (p.o !== expect.orgRef || p.b !== expect.branchRef || typeof p.v !== "string") throw new DomainError("CHECKIN_INVALID", "this code is for another place");
  if (typeof p.e !== "number" || p.e * 1000 <= Date.parse(expect.now)) throw new DomainError("CHECKIN_EXPIRED", "this check-in code has expired; ask the front desk");
  return { visitRef: p.v };
}
