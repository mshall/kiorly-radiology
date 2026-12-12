import { randomUUID } from "node:crypto";
import { DomainError } from "@kiorly/radiology-domain";
import { DomainError as VfError, VERTICAL_AGGREGATES, bookingHeldData, bookingHoldResolvedData, depositFor, emitOutboxEvent, placeHold } from "@kiorly/vertical-framework";
import type { BookingHold, DepositPolicy, HoldChannel } from "@kiorly/vertical-framework";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { featureOn, flagOn } from "./pacs-integration.ts";
import { getConfig } from "./setup.ts";
import { contractPort, verticalRoutedWhen, FLAG_VERTICAL_EVENTS } from "./wire.ts";

/**
 * S01 online self-booking (Radiology side), on the shared KVF `scheduling` core: a short hold on a slot while the patient (Kiorly app, web widget) or the
 * front desk finishes booking. The hold occupies the machine through an equipment_slots row ('hold:<id>'), so the database exclusion constraint keeps
 * holds and bookings from overlapping; confirming turns the hold's slot into the booking's slot in the same transaction; an expired hold stops blocking at
 * the next sweep (every placement and booking sweeps the machine first). A deposit is recorded from the centre's policy, never charged here.
 * Events VerticalBookingHeld / VerticalBookingHoldResolved (contracts 1.56.0) stay in the local outbox (no Kiorly receiver accepts them yet).
 */
export const FLAG_ONLINE_BOOKING = "radiology.online_booking";
const slotKey = (holdId: string) => `hold:${holdId}`;
const toHold = (r: Record<string, any>, orgId: string): BookingHold => ({
  holdId: r.id, product: "RADIOLOGY", orgRef: orgId, serviceRef: r.service_id, resourceRef: r.equipment_id, startsAt: new Date(r.starts_at).toISOString(), endsAt: new Date(r.ends_at).toISOString(),
  holdExpiresAt: new Date(r.hold_expires_at).toISOString(), channel: r.channel, ...(r.patient_key ? { patientRef: r.patient_key } : {}),
  ...(r.deposit_required_minor ? { depositRequiredMinor: Number(r.deposit_required_minor), currency: r.currency } : {}), state: r.state, ...(r.booking_id ? { bookingRef: r.booking_id } : {}),
  ...(r.resolved_at ? { resolvedAt: new Date(r.resolved_at).toISOString() } : {}) });
const conv = (e: unknown): never => { if (e instanceof VfError) throw new DomainError(e.code, e.message); throw e; };
async function emitHold(c: Tx, h: BookingHold, name: "VerticalBookingHeld" | "VerticalBookingHoldResolved", at: string) {
  const payload = name === "VerticalBookingHeld" ? bookingHeldData(h) : bookingHoldResolvedData(h);
  await emitOutboxEvent(c, { eventId: randomUUID(), name, occurredAt: at, tenantId: h.orgRef, idempotencyKey: `${name}:${h.holdId}:${h.state}`, payload },
    { aggregates: VERTICAL_AGGREGATES, contract: contractPort, routed: verticalRoutedWhen(await flagOn(c, h.orgRef, FLAG_VERTICAL_EVENTS)), strict: process.env.KX_CONTRACT_STRICT === "1", conflictTarget: "idempotency_key" });
}

/** Expires the holds whose time ran out (all of the organisation's, or one machine's): the slot row stops blocking and the resolution is recorded once. */
export async function sweepHolds(c: Tx, orgId: string, now: string, equipmentId?: string): Promise<number> {
  const due = (await c.query("select * from booking_holds where org_id=$1 and state='HELD' and hold_expires_at <= $2 and ($3::text is null or equipment_id=$3) for update skip locked", [orgId, now, equipmentId ?? null])).rows;
  for (const r of due) {
    await c.query("update equipment_slots set active=false where booking_id=$1", [slotKey(r.id)]);
    const u = (await c.query("update booking_holds set state='EXPIRED', resolved_at=$3 where org_id=$1 and id=$2 returning *", [orgId, r.id, now])).rows[0]!;
    await emitHold(c, toHold(u, orgId), "VerticalBookingHoldResolved", now);
  }
  return due.length;
}

/** Called by createBooking inside its transaction: the hold must be the caller's open hold for the same machine and time; its slot row makes way for the booking's. */
export async function consumeHold(c: Tx, orgId: string, holdId: string, b: { bookingId: string; equipmentId: string; start: string; end: string; patientKey?: string }, now: string) {
  const r = (await c.query("select * from booking_holds where org_id=$1 and id=$2 for update", [orgId, holdId])).rows[0];
  if (!r) throw new DomainError("NOT_FOUND", "hold");
  if (r.equipment_id !== b.equipmentId || new Date(r.starts_at).toISOString() !== new Date(b.start).toISOString() || new Date(r.ends_at).toISOString() !== new Date(b.end).toISOString()) throw new DomainError("HOLD_MISMATCH", "the booking is not for the held machine and time");
  if (r.patient_key && b.patientKey && r.patient_key !== b.patientKey) throw new DomainError("HOLD_MISMATCH", "the hold is for another patient");
  try { placeHoldStateCheck(toHold(r, orgId), now); } catch (e) { conv(e); }
  await c.query("update equipment_slots set active=false where booking_id=$1", [slotKey(holdId)]);
  const u = (await c.query("update booking_holds set state='CONFIRMED', booking_id=$3, resolved_at=$4 where org_id=$1 and id=$2 returning *", [orgId, holdId, b.bookingId, now])).rows[0]!;
  await emitHold(c, toHold(u, orgId), "VerticalBookingHoldResolved", now);
}
function placeHoldStateCheck(h: BookingHold, now: string) {
  if (h.state === "EXPIRED") throw new VfError("HOLD_EXPIRED", "the hold ran out; choose the slot again");
  if (h.state !== "HELD") throw new VfError("INVALID_TRANSITION", `the hold is already ${h.state}`);
  if (Date.parse(h.holdExpiresAt) <= Date.parse(now)) throw new VfError("HOLD_EXPIRED", "the hold ran out; choose the slot again");
}

export function holdsApi(d: Deps) {
  const { db } = d;
  /** Places a hold (front desk: STAFF; the partner API passes KIOREX_APP or WEB_WIDGET). Validated by KVF placeHold; the machine's lock and the exclusion constraint decide races. */
  async function placeBookingHold(p: Principal, i: { serviceId?: unknown; equipmentId?: unknown; start?: unknown; end?: unknown; patientKey?: unknown; channel?: unknown; holdMinutes?: unknown; sourceRef?: string }) {
    requirePermission(p, "radiology.register"); const now = d.now();
    for (const k of ["serviceId", "equipmentId", "start", "end"] as const) if (typeof i[k] !== "string" || !i[k]) throw new DomainError("INVALID_INPUT", `${k} is required`);
    const channel = (i.channel ?? "STAFF") as HoldChannel; if (!["KIOREX_APP", "WEB_WIDGET", "STAFF"].includes(channel)) throw new DomainError("INVALID_INPUT", "channel");
    return db.tenant(p.orgId, async (c) => {
      if (!(await featureOn(c, p.orgId, FLAG_ONLINE_BOOKING))) throw new DomainError("FEATURE_DISABLED", `${FLAG_ONLINE_BOOKING} is off for this organisation`);
      const svc = (await c.query("select s.id, s.price_minor, s.modality, dp.branch_id from services s join departments dp on dp.id=s.department_id where s.id=$1", [i.serviceId])).rows[0]; if (!svc) throw new DomainError("NOT_FOUND", "service");
      const eq = (await c.query("select id, branch_id, status, modalities, turnaround_minutes from equipment where id=$1", [i.equipmentId])).rows[0]; if (!eq) throw new DomainError("NOT_FOUND", "equipment");
      if (eq.status !== "IN_SERVICE" || eq.branch_id !== svc.branch_id || !(eq.modalities as string[]).includes(svc.modality)) throw new DomainError("SLOT_UNAVAILABLE", "the machine cannot perform this service");
      if (typeof i.patientKey === "string" && !(await c.query("select 1 from patients where patient_key=$1", [i.patientKey])).rowCount) throw new DomainError("NOT_FOUND", "patient");
      await c.query("select pg_advisory_xact_lock(hashtext($1))", [`equip:${p.orgId}:${eq.id}`]);
      await sweepHolds(c, p.orgId, now, eq.id);
      const policy = await getConfig<DepositPolicy>(c, p.orgId, "booking_deposit", { kind: "NONE" });
      const deposit = depositFor(Number(svc.price_minor), policy);
      let h: BookingHold;
      try { h = placeHold({ holdId: `hold_${randomUUID().slice(0, 12)}`, product: "RADIOLOGY", orgRef: p.orgId, serviceRef: svc.id, resourceRef: eq.id, startsAt: new Date(i.start as string).toISOString(), endsAt: new Date(i.end as string).toISOString(), channel,
        ...(typeof i.patientKey === "string" ? { patientRef: i.patientKey } : {}), ...(deposit ? { depositRequiredMinor: deposit, currency: "EGP" } : {}), ...(i.holdMinutes !== undefined ? { holdMinutes: Number(i.holdMinutes) } : {}) },
        { now, bookings: [], holds: [], leadMinutes: 0 }); } catch (e) { return conv(e); }
      const half = (Number(eq.turnaround_minutes ?? 0) * 60000) / 2;
      try { await c.query("savepoint hold"); await c.query("insert into equipment_slots(id,org_id,equipment_id,booking_id,during) values($1,$2,$3,$4,tstzrange($5,$6,'[)'))", [randomUUID(), p.orgId, eq.id, slotKey(h.holdId), new Date(Date.parse(h.startsAt) - half).toISOString(), new Date(Date.parse(h.endsAt) + half).toISOString()]); }
      catch (e) { await c.query("rollback to savepoint hold"); if ((e as { code?: string }).code === "23P01") throw new DomainError("SLOT_TAKEN", "this slot was just taken; choose another"); throw e; }
      await c.query("insert into booking_holds(org_id,id,service_id,equipment_id,branch_id,starts_at,ends_at,hold_expires_at,channel,patient_key,source_ref,deposit_required_minor,currency,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)",
        [p.orgId, h.holdId, svc.id, eq.id, svc.branch_id, h.startsAt, h.endsAt, h.holdExpiresAt, channel, h.patientRef ?? null, i.sourceRef ?? null, h.depositRequiredMinor ?? null, h.currency ?? null, p.userId]);
      await emitHold(c, h, "VerticalBookingHeld", now);
      await audit(c, p.orgId, p.userId, "BOOKING_HELD", "booking_hold", h.holdId, { channel, until: h.holdExpiresAt });
      return { holdId: h.holdId, holdExpiresAt: h.holdExpiresAt, startsAt: h.startsAt, endsAt: h.endsAt, equipmentId: eq.id, ...(h.depositRequiredMinor ? { depositRequiredMinor: h.depositRequiredMinor, currency: h.currency, depositCharged: false } : {}) };
    });
  }
  async function releaseBookingHold(p: Principal, holdId: string) {
    requirePermission(p, "radiology.register"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const r = (await c.query("select * from booking_holds where org_id=$1 and id=$2 for update", [p.orgId, holdId])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "hold");
      if (r.state === "RELEASED") return { holdId, state: "RELEASED" };
      if (r.state !== "HELD") throw new DomainError("INVALID_TRANSITION", `the hold is already ${r.state}`);
      await c.query("update equipment_slots set active=false where booking_id=$1", [slotKey(holdId)]);
      const u = (await c.query("update booking_holds set state='RELEASED', resolved_at=$3 where org_id=$1 and id=$2 returning *", [p.orgId, holdId, now])).rows[0]!;
      await emitHold(c, toHold(u, p.orgId), "VerticalBookingHoldResolved", now);
      return { holdId, state: "RELEASED" };
    });
  }
  async function getBookingHold(p: Principal, holdId: string) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => { const r = (await c.query("select * from booking_holds where org_id=$1 and id=$2", [p.orgId, holdId])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "hold"); return toHold(r, p.orgId); });
  }
  /** Worker tick: expire every organisation's run-out holds (main.ts may schedule it; placement and booking also sweep their machine). */
  async function holdSweepTick(): Promise<number> {
    const orgs = (await db.system((c) => c.query("select distinct org_id from booking_holds where state='HELD'"))).rows.map((r) => r.org_id as string);
    let n = 0; for (const o of orgs) n += await db.tenant(o, (c) => sweepHolds(c, o, d.now())); return n;
  }
  return { placeBookingHold, releaseBookingHold, getBookingHold, holdSweepTick };
}
