/**
 * S01 online self-booking, KVF `scheduling` (KVF 1.4): bookable slots from opening hours, and short holds on a slot while the patient finishes booking
 * (contracts 1.56.0 VerticalBookingHeld / VerticalBookingHoldResolved). Pure: the product stores holds and bookings, locks the resource in its own
 * transaction and passes the busy intervals in. Times are ISO-8601 instants; opening hours are local wall-clock times in the organisation's time zone.
 * A deposit is RECORDED as an amount due, never charged here (live payments stay under the product's own Kiorly Pay flag).
 * Reference: Clinic slot-engine holds (ADR-005), Radiology scheduling invariants.
 */
import { DomainError } from "./errors.ts";
import type { VerticalProduct } from "./vertical-features.ts";

const MIN = 60_000;
const bad = (m: string) => new DomainError("INVALID_INPUT", m);
const ms = (iso: string, what: string): number => { const t = Date.parse(iso); if (!Number.isFinite(t)) throw bad(`${what} must be an ISO date-time`); return t; };

/** Offset of `tz` from UTC at the instant `t` (minutes, positive east). */
export function tzOffsetMinutes(t: number, tz: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((asUtc - Math.floor(t / 1000) * 1000) / MIN);
}
/** The UTC instant of a local wall-clock date and time ("2027-03-04", "09:30") in `tz` (DST-safe: re-checks the offset at the result). */
export function zonedTime(date: string, hhmm: string, tz: string): number {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number]; const [h, mi] = hhmm.split(":").map(Number) as [number, number];
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - tzOffsetMinutes(guess, tz) * MIN;
  return guess - tzOffsetMinutes(first, tz) * MIN;
}
/** Local calendar day (YYYY-MM-DD) of an instant in `tz`. */
export const localDate = (iso: string, tz: string): string => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const weekday = (date: string): number => new Date(`${date}T12:00:00Z`).getUTCDay();
const nextDate = (date: string): string => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export interface Interval { startsAt: string; endsAt: string }
/** Half-open intervals [start, end) overlap. */
export const overlaps = (a: Interval, b: Interval): boolean => ms(a.startsAt, "startsAt") < ms(b.endsAt, "endsAt") && ms(b.startsAt, "startsAt") < ms(a.endsAt, "endsAt");

export interface OpeningHours { weekday: number; from: string; to: string }
export interface SlotRule {
  serviceRef: string; durationMinutes: number; timeZone: string; hours: readonly OpeningHours[];
  /** Grid step (default = duration). */ stepMinutes?: number;
  /** Turnover time after each visit that blocks the next start (chair turnover, room cleaning). */ bufferMinutes?: number;
  /** Earliest bookable start from now (default 60 minutes). */ leadMinutes?: number;
  /** Furthest bookable day from now (default 60 days). */ horizonDays?: number;
}
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export function checkSlotRule(r: SlotRule): void {
  if (!r.serviceRef) throw bad("serviceRef is required");
  if (!Number.isInteger(r.durationMinutes) || r.durationMinutes < 5 || r.durationMinutes > 720) throw bad("durationMinutes must be 5 to 720");
  if (r.stepMinutes !== undefined && (!Number.isInteger(r.stepMinutes) || r.stepMinutes < 5)) throw bad("stepMinutes must be 5 or more");
  if (r.bufferMinutes !== undefined && (!Number.isInteger(r.bufferMinutes) || r.bufferMinutes < 0 || r.bufferMinutes > 240)) throw bad("bufferMinutes must be 0 to 240");
  try { new Intl.DateTimeFormat("en", { timeZone: r.timeZone }); } catch { throw bad(`unknown time zone ${r.timeZone}`); }
  for (const h of r.hours) {
    if (!Number.isInteger(h.weekday) || h.weekday < 0 || h.weekday > 6) throw bad("weekday must be 0 (Sunday) to 6");
    if (!HHMM.test(h.from) || !HHMM.test(h.to) || h.from >= h.to) throw bad(`opening hours ${h.from}-${h.to} are not a time range`);
  }
}

/**
 * Free slots between `from` and `to`: on the opening-hours grid, at least `leadMinutes` from now, within the horizon, and not overlapping any busy
 * interval (bookings, active holds, equipment downtime), each widened by the turnover buffer.
 */
export function freeSlots(rule: SlotRule, i: { from: string; to: string; now: string; busy: readonly Interval[] }): Interval[] {
  checkSlotRule(rule);
  const now = ms(i.now, "now"), from = Math.max(ms(i.from, "from"), now + (rule.leadMinutes ?? 60) * MIN), to = Math.min(ms(i.to, "to"), now + (rule.horizonDays ?? 60) * 86_400_000);
  const dur = rule.durationMinutes * MIN, step = (rule.stepMinutes ?? rule.durationMinutes) * MIN, buf = (rule.bufferMinutes ?? 0) * MIN;
  const busy = i.busy.map((b) => [ms(b.startsAt, "busy.startsAt") - buf, ms(b.endsAt, "busy.endsAt") + buf] as const);
  const out: Interval[] = [];
  if (from >= to) return out;
  for (let day = localDate(new Date(from).toISOString(), rule.timeZone); zonedTime(day, "00:00", rule.timeZone) < to; day = nextDate(day)) {
    for (const h of rule.hours.filter((x) => x.weekday === weekday(day))) {
      const open = zonedTime(day, h.from, rule.timeZone), close = zonedTime(day, h.to, rule.timeZone);
      for (let s = open; s + dur <= close; s += step) {
        if (s < from || s + dur > to) continue;
        if (busy.some(([b0, b1]) => s < b1 && b0 < s + dur)) continue;
        out.push({ startsAt: new Date(s).toISOString(), endsAt: new Date(s + dur).toISOString() });
      }
    }
    if (out.length > 2000) break;
  }
  return out;
}

export type HoldChannel = "KIOREX_APP" | "WEB_WIDGET" | "STAFF";
export const HOLD_CHANNELS: readonly HoldChannel[] = ["KIOREX_APP", "WEB_WIDGET", "STAFF"];
export type HoldState = "HELD" | "CONFIRMED" | "EXPIRED" | "RELEASED";
export interface BookingHold extends Interval {
  holdId: string; product: VerticalProduct; orgRef: string; serviceRef: string; resourceRef?: string; channel: HoldChannel; patientRef?: string;
  holdExpiresAt: string; depositRequiredMinor?: number; currency?: string; state: HoldState; bookingRef?: string; resolvedAt?: string;
}
export const HOLD_DEFAULT_MINUTES = 10;
export const HOLD_MAX_MINUTES = 30;
export type DepositPolicy = { kind: "NONE" } | { kind: "FIXED"; amountMinor: number } | { kind: "PERCENT"; percent: number };
/** The deposit due for a booking (recorded, never charged here). Percent rounds up to a whole minor unit and never exceeds the price. */
export function depositFor(priceMinor: number, p: DepositPolicy): number {
  if (!Number.isInteger(priceMinor) || priceMinor < 0) throw bad("priceMinor must be a whole amount");
  if (p.kind === "NONE") return 0;
  if (p.kind === "FIXED") { if (!Number.isInteger(p.amountMinor) || p.amountMinor < 0) throw bad("deposit must be a whole amount"); return Math.min(p.amountMinor, priceMinor); }
  if (!(p.percent > 0 && p.percent <= 100)) throw bad("deposit percent must be above 0 and at most 100");
  return Math.min(priceMinor, Math.ceil((priceMinor * p.percent) / 100));
}

/** An active hold blocks the slot until it is confirmed (then the booking blocks it) or its time runs out. */
export const holdActive = (h: BookingHold, now: string): boolean => h.state === "HELD" && ms(h.holdExpiresAt, "holdExpiresAt") > ms(now, "now");

/**
 * Places a hold. `conflicts` are the bookings and holds on the same resource (or service when there is no resource) that the product read under its lock:
 * an overlapping booking or ACTIVE hold refuses with SLOT_TAKEN. A slot in the past or inside the lead time is refused.
 */
export function placeHold(i: Omit<BookingHold, "state" | "holdExpiresAt" | "bookingRef" | "resolvedAt"> & { holdMinutes?: number }, ctx: { now: string; bookings: readonly Interval[]; holds: readonly BookingHold[]; leadMinutes?: number }): BookingHold {
  if (!i.holdId || !i.orgRef || !i.serviceRef) throw bad("holdId, orgRef and serviceRef are required");
  const s = ms(i.startsAt, "startsAt"), e = ms(i.endsAt, "endsAt"), now = ms(ctx.now, "now");
  if (e <= s) throw bad("endsAt must be after startsAt");
  if (s < now + (ctx.leadMinutes ?? 0) * MIN) throw new DomainError("SLOT_NOT_BOOKABLE", "the slot is in the past or inside the booking lead time");
  const minutes = i.holdMinutes ?? HOLD_DEFAULT_MINUTES;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > HOLD_MAX_MINUTES) throw bad(`a hold lasts 1 to ${HOLD_MAX_MINUTES} minutes`);
  if (i.depositRequiredMinor !== undefined && (!Number.isInteger(i.depositRequiredMinor) || i.depositRequiredMinor < 0)) throw bad("depositRequiredMinor must be a whole amount");
  if (i.depositRequiredMinor && !/^[A-Z]{3}$/.test(i.currency ?? "")) throw bad("a deposit needs a currency");
  if (ctx.bookings.some((b) => overlaps(b, i)) || ctx.holds.some((h) => h.holdId !== i.holdId && holdActive(h, ctx.now) && overlaps(h, i))) throw new DomainError("SLOT_TAKEN", "this slot was just taken; choose another");
  const { holdMinutes: _m, ...rest } = i; void _m;
  return { ...rest, state: "HELD", holdExpiresAt: new Date(Math.min(now + minutes * MIN, s)).toISOString() };
}

export type HoldOutcome = "CONFIRMED" | "EXPIRED" | "RELEASED";
/**
 * Resolves a hold. CONFIRMED needs an unexpired HELD hold and the booking reference; RELEASED (patient or staff let it go) needs HELD; EXPIRED is the
 * sweeper's answer once the time is up. Repeating the same resolution returns the hold unchanged (idempotent); any other change of a resolved hold is refused.
 */
export function resolveHold(h: BookingHold, outcome: HoldOutcome, ctx: { now: string; bookingRef?: string }): BookingHold {
  if (h.state === outcome) return h;
  if (h.state !== "HELD") throw new DomainError("INVALID_TRANSITION", `the hold is already ${h.state}`);
  const expired = !holdActive(h, ctx.now);
  if (outcome === "CONFIRMED") {
    if (expired) throw new DomainError("HOLD_EXPIRED", "the hold ran out; choose the slot again");
    if (!ctx.bookingRef) throw bad("bookingRef is required to confirm");
    return { ...h, state: "CONFIRMED", bookingRef: ctx.bookingRef, resolvedAt: ctx.now };
  }
  if (outcome === "EXPIRED" && !expired) throw new DomainError("INVALID_TRANSITION", "the hold has not run out yet");
  return { ...h, state: outcome, resolvedAt: ctx.now };
}
/** Holds the sweeper should mark EXPIRED now. */
export const holdsToExpire = (holds: readonly BookingHold[], now: string): BookingHold[] => holds.filter((h) => h.state === "HELD" && !holdActive(h, now));

/** Contract payloads (contracts 1.56.0, v2-draft): ids, times, channel, opaque patient key and the recorded deposit only. */
export function bookingHeldData(h: BookingHold): Record<string, unknown> {
  return { holdId: h.holdId, product: h.product, orgRef: h.orgRef, serviceRef: h.serviceRef, startsAt: h.startsAt, endsAt: h.endsAt, holdExpiresAt: h.holdExpiresAt, channel: h.channel,
    ...(h.patientRef ? { patientRef: h.patientRef } : {}), ...(h.depositRequiredMinor ? { depositRequiredMinor: h.depositRequiredMinor, currency: h.currency } : {}) };
}
export function bookingHoldResolvedData(h: BookingHold): Record<string, unknown> {
  if (h.state === "HELD" || !h.resolvedAt) throw bad("the hold is not resolved");
  return { holdId: h.holdId, product: h.product, orgRef: h.orgRef, outcome: h.state, ...(h.bookingRef ? { bookingRef: h.bookingRef } : {}), resolvedAt: h.resolvedAt };
}
