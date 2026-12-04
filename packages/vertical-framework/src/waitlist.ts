/**
 * S02 waitlist and cancellation backfill, KVF `waitlist` (KVF 1.4). When a slot is freed, the next suitable waiting patients are offered it; the first
 * acceptance books it, later acceptances are told it has gone, unanswered offers lapse. Pure: the product stores entries and offers and sends the
 * offer through the Kiorex MessagingHub (ADR-101) only when the patient consented to messages (the consent-aware send plan is @kiorex/engines engagement).
 * Order: priority (clinical urgency set by staff, never by the patient), then the time the patient joined. Nobody is offered a slot outside their window.
 */
import { DomainError } from "./errors.ts";
import type { Interval } from "./scheduling.ts";

const bad = (m: string) => new DomainError("INVALID_INPUT", m);
const t = (iso: string) => { const v = Date.parse(iso); if (!Number.isFinite(v)) throw bad("dates must be ISO date-times"); return v; };

export type WaitPriority = "URGENT" | "SOON" | "ROUTINE";
const RANK: Record<WaitPriority, number> = { URGENT: 0, SOON: 1, ROUTINE: 2 };
export type WaitState = "WAITING" | "OFFERED" | "BOOKED" | "REMOVED";
export interface WaitlistEntry {
  entryId: string; patientRef: string; serviceRef: string; resourceRef?: string; priority: WaitPriority; joinedAt: string; state: WaitState;
  /** The patient can come between these (each optional). */ earliest?: string; latest?: string;
  /** Local weekdays the patient can come (0 Sunday ... 6); empty or missing means any. */ weekdays?: readonly number[];
  /** The patient agreed to be contacted with offers (consent-aware send). */ contactConsent: boolean;
}
export type OfferState = "OPEN" | "ACCEPTED" | "TAKEN" | "DECLINED" | "LAPSED";
export interface SlotOffer extends Interval { offerId: string; entryId: string; slotRef: string; offeredAt: string; expiresAt: string; state: OfferState }

const fits = (e: WaitlistEntry, slot: Interval & { serviceRef: string; resourceRef?: string; weekday: number }) =>
  e.state === "WAITING" && e.serviceRef === slot.serviceRef && (!e.resourceRef || e.resourceRef === slot.resourceRef) &&
  (!e.earliest || t(slot.startsAt) >= t(e.earliest)) && (!e.latest || t(slot.endsAt) <= t(e.latest)) && (!e.weekdays?.length || e.weekdays.includes(slot.weekday));

/** Waiting entries that may be offered this slot, best first. Entries without contact consent are listed for staff to phone, never messaged. */
export function candidatesFor(entries: readonly WaitlistEntry[], slot: Interval & { serviceRef: string; resourceRef?: string; weekday: number }): { message: WaitlistEntry[]; phoneOnly: WaitlistEntry[] } {
  const ranked = entries.filter((e) => fits(e, slot)).sort((a, b) => RANK[a.priority] - RANK[b.priority] || t(a.joinedAt) - t(b.joinedAt) || a.entryId.localeCompare(b.entryId));
  return { message: ranked.filter((e) => e.contactConsent), phoneOnly: ranked.filter((e) => !e.contactConsent) };
}

/** Offers for the first `fanOut` candidates (default 3) that answer within `minutes` (default 30, never past the slot's start). */
export function makeOffers(slot: Interval & { slotRef: string }, candidates: readonly WaitlistEntry[], ctx: { now: string; newId: () => string; fanOut?: number; minutes?: number }): SlotOffer[] {
  const fan = ctx.fanOut ?? 3, minutes = ctx.minutes ?? 30;
  if (!Number.isInteger(fan) || fan < 1 || fan > 20) throw bad("fanOut must be 1 to 20");
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 24 * 60) throw bad("offer minutes must be 5 to 1440");
  if (t(slot.startsAt) <= t(ctx.now)) throw new DomainError("SLOT_NOT_BOOKABLE", "the slot has already started");
  const expiresAt = new Date(Math.min(t(ctx.now) + minutes * 60_000, t(slot.startsAt))).toISOString();
  return candidates.slice(0, fan).map((e) => ({ offerId: ctx.newId(), entryId: e.entryId, slotRef: slot.slotRef, startsAt: slot.startsAt, endsAt: slot.endsAt, offeredAt: ctx.now, expiresAt, state: "OPEN" as const }));
}

/**
 * The patient answers an offer. The first OPEN, unexpired acceptance for a slot wins (ACCEPTED); every other open offer for that slot becomes TAKEN.
 * An acceptance after the slot went, or after the offer lapsed, is answered TAKEN or LAPSED and books nothing. Decline frees the patient's place in line (stays WAITING).
 */
export function answerOffer(offers: readonly SlotOffer[], offerId: string, answer: "ACCEPT" | "DECLINE", now: string): { offers: SlotOffer[]; result: OfferState } {
  const o = offers.find((x) => x.offerId === offerId); if (!o) throw new DomainError("NOT_FOUND", "offer");
  if (o.state !== "OPEN") return { offers: [...offers], result: o.state };
  if (t(now) >= t(o.expiresAt)) return { offers: offers.map((x) => (x.offerId === offerId ? { ...x, state: "LAPSED" as const } : x)), result: "LAPSED" };
  if (answer === "DECLINE") return { offers: offers.map((x) => (x.offerId === offerId ? { ...x, state: "DECLINED" as const } : x)), result: "DECLINED" };
  if (offers.some((x) => x.slotRef === o.slotRef && x.state === "ACCEPTED")) return { offers: offers.map((x) => (x.offerId === offerId ? { ...x, state: "TAKEN" as const } : x)), result: "TAKEN" };
  return { offers: offers.map((x) => (x.offerId === offerId ? { ...x, state: "ACCEPTED" as const } : x.slotRef === o.slotRef && x.state === "OPEN" ? { ...x, state: "TAKEN" as const } : x)), result: "ACCEPTED" };
}
/** Open offers whose time is up. */
export const lapsedOffers = (offers: readonly SlotOffer[], now: string): SlotOffer[] => offers.filter((o) => o.state === "OPEN" && t(now) >= t(o.expiresAt));
