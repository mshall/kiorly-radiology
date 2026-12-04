/**
 * S21 referrer portal, KVF `referrals` (KVF 1.4): an external doctor sends a referral, follows its status and sees results only once released, through a
 * referrer link bound to that referral (consent, expiry and revoke, as Radiology sharing). Pure. The referrer view is a projection: no notes, no other
 * visits, no unreleased result, no payment data. Clinical acceptance is a person's decision; nothing here decides a clinical step.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { DomainError } from "./errors.ts";

const bad = (m: string) => new DomainError("INVALID_INPUT", m);

export type ReferralState = "RECEIVED" | "ACCEPTED" | "DECLINED" | "SCHEDULED" | "SEEN" | "RESULT_RELEASED" | "CLOSED" | "CANCELLED";
export const REFERRAL_TRANSITIONS: Readonly<Record<ReferralState, readonly ReferralState[]>> = {
  RECEIVED: ["ACCEPTED", "DECLINED", "CANCELLED"], ACCEPTED: ["SCHEDULED", "CANCELLED"], SCHEDULED: ["SEEN", "CANCELLED"], SEEN: ["RESULT_RELEASED", "CLOSED"],
  RESULT_RELEASED: ["CLOSED"], DECLINED: [], CLOSED: [], CANCELLED: [],
};
export interface Referral {
  referralId: string; orgRef: string; patientRef: string; referrerRef: string; reason: string; state: ReferralState; receivedAt: string;
  history: { from: ReferralState; to: ReferralState; at: string; by: string; note?: string }[];
  scheduledFor?: string; releasedResults: { resultRef: string; releasedAt: string; title: string }[];
}
export function receiveReferral(i: { referralId: string; orgRef: string; patientRef: string; referrerRef: string; reason: string; at: string }): Referral {
  if (!i.referralId || !i.orgRef || !i.patientRef || !i.referrerRef) throw bad("referralId, orgRef, patientRef and referrerRef are required");
  if (!i.reason?.trim() || i.reason.length > 2000) throw bad("a reason of up to 2000 characters is required");
  return { ...i, reason: i.reason.trim(), state: "RECEIVED", receivedAt: i.at, history: [], releasedResults: [] };
}
/** Moves a referral. DECLINED and CANCELLED need a reason; SCHEDULED needs the time. */
export function moveReferral(r: Referral, to: ReferralState, i: { at: string; by: string; note?: string; scheduledFor?: string }): Referral {
  if (!REFERRAL_TRANSITIONS[r.state].includes(to)) throw new DomainError("INVALID_TRANSITION", `a referral cannot go from ${r.state} to ${to}`);
  if ((to === "DECLINED" || to === "CANCELLED") && !i.note?.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
  if (to === "SCHEDULED" && !Number.isFinite(Date.parse(i.scheduledFor ?? ""))) throw bad("scheduledFor is required");
  return { ...r, state: to, ...(to === "SCHEDULED" ? { scheduledFor: i.scheduledFor } : {}), history: [...r.history, { from: r.state, to, at: i.at, by: i.by, ...(i.note?.trim() ? { note: i.note.trim() } : {}) }] };
}
/** A released result becomes visible to the referrer; the state moves to RESULT_RELEASED the first time. */
export function releaseResult(r: Referral, res: { resultRef: string; title: string; at: string; by: string }): Referral {
  if (r.state !== "SEEN" && r.state !== "RESULT_RELEASED") throw new DomainError("INVALID_TRANSITION", "results are released after the patient was seen");
  if (r.releasedResults.some((x) => x.resultRef === res.resultRef)) return r;
  const withRes = { ...r, releasedResults: [...r.releasedResults, { resultRef: res.resultRef, releasedAt: res.at, title: res.title }] };
  return r.state === "SEEN" ? moveReferral(withRes, "RESULT_RELEASED", { at: res.at, by: res.by }) : withRes;
}

/** Referrer link: a random secret given once to the referrer; only its SHA-256 is stored. Expires; can be revoked; the patient's consent is recorded. */
export interface ReferrerLink { linkId: string; referralId: string; referrerRef: string; secretSha256: string; expiresAt: string; revokedAt?: string; consentRef: string }
export const linkSecretHash = (secret: string): string => createHash("sha256").update(secret).digest("hex");
export function issueReferrerLink(r: Referral, i: { linkId: string; secret: string; days: number; now: string; consentRef: string }): ReferrerLink {
  if (!i.secret || i.secret.length < 32) throw bad("the link secret must be 32 characters or more");
  if (!Number.isInteger(i.days) || i.days < 1 || i.days > 90) throw bad("a referrer link lasts 1 to 90 days");
  if (!i.consentRef) throw new DomainError("CONSENT_REQUIRED", "sharing with the referrer needs the patient's consent");
  if (r.state === "CANCELLED" || r.state === "DECLINED") throw new DomainError("INVALID_TRANSITION", "this referral is closed");
  return { linkId: i.linkId, referralId: r.referralId, referrerRef: r.referrerRef, secretSha256: linkSecretHash(i.secret), expiresAt: new Date(Date.parse(i.now) + i.days * 86_400_000).toISOString(), consentRef: i.consentRef };
}
export const revokeReferrerLink = (l: ReferrerLink, at: string): ReferrerLink => (l.revokedAt ? l : { ...l, revokedAt: at });
/** Opens a link (constant-time compare). Unknown, wrong, revoked and expired links all answer the same way the caller maps to 404. */
export function openReferrerLink(l: ReferrerLink | undefined, secret: string, now: string): ReferrerLink {
  const fail = () => new DomainError("LINK_NOT_ACTIVE", "this link is not active");
  if (!l) throw fail();
  const a = Buffer.from(linkSecretHash(secret), "hex"), b = Buffer.from(l.secretSha256, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b) || l.revokedAt || Date.parse(now) >= Date.parse(l.expiresAt)) throw fail();
  return l;
}
/** What the referrer sees: status, timeline without staff notes, the appointment time and released results only. */
export function referrerView(r: Referral) {
  return { referralId: r.referralId, state: r.state, receivedAt: r.receivedAt, ...(r.scheduledFor && r.state !== "CANCELLED" ? { scheduledFor: r.scheduledFor } : {}),
    timeline: r.history.map((h) => ({ state: h.to, at: h.at })), results: r.releasedResults.map((x) => ({ resultRef: x.resultRef, title: x.title, releasedAt: x.releasedAt })) };
}
