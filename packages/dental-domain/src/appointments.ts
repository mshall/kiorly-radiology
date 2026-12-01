import { DomainError, applyEvent, newTracked } from "@kiorly/vertical-framework";
import type { ApplyOptions, MachineDef, Tracked } from "@kiorly/vertical-framework";
import { chairConflicts } from "./resources.ts";
import type { ChairBooking } from "./resources.ts";

/**
 * Dental appointments and chair scheduling. In an INTEGRATED_DEPARTMENT the host Clinic stays the system of record for the visit (ADR-005);
 * KDE records the chair, the dentist and the planned procedures so the chair, turnover and plan item are never double booked.
 */
export type AppointmentState = "BOOKED" | "CONFIRMED" | "CHECKED_IN" | "IN_CHAIR" | "COMPLETED" | "NO_SHOW" | "CANCELLED" | "RESCHEDULED";
export type AppointmentEvent = "confirm" | "check_in" | "seat" | "complete" | "no_show" | "cancel" | "reschedule";
export const APPOINTMENT_STATES: readonly AppointmentState[] = ["BOOKED", "CONFIRMED", "CHECKED_IN", "IN_CHAIR", "COMPLETED", "NO_SHOW", "CANCELLED", "RESCHEDULED"];
export const appointmentMachine: MachineDef<AppointmentState, AppointmentEvent> = {
  name: "dental-appointment", initial: "BOOKED", terminal: ["COMPLETED", "NO_SHOW", "CANCELLED", "RESCHEDULED"],
  transitions: {
    BOOKED: { confirm: "CONFIRMED", check_in: "CHECKED_IN", no_show: "NO_SHOW", cancel: "CANCELLED", reschedule: "RESCHEDULED" },
    CONFIRMED: { check_in: "CHECKED_IN", no_show: "NO_SHOW", cancel: "CANCELLED", reschedule: "RESCHEDULED" },
    CHECKED_IN: { seat: "IN_CHAIR", cancel: "CANCELLED" },
    IN_CHAIR: { complete: "COMPLETED" },
  },
};
export interface Appointment {
  id: string; patientRef: string; chairId: string; dentistId: string; start: string; end: string; reason: string;
  planId?: string; itemIds: string[]; procedureCodes: string[]; rescheduledTo?: string; state: Tracked<AppointmentState>;
}
export function bookAppointment(i: { id: string; patientRef: string; chairId: string; dentistId: string; start: string; end: string; reason: string; planId?: string; itemIds?: string[]; procedureCodes?: string[] }): Appointment {
  const s = Date.parse(i.start), e = Date.parse(i.end);
  if (!(s < e)) throw new DomainError("BAD_REQUEST", "an appointment ends after it starts");
  if (e - s > 8 * 3_600_000) throw new DomainError("BAD_REQUEST", "an appointment is at most 8 hours");
  if (!i.reason?.trim()) throw new DomainError("BAD_REQUEST", "a reason is required");
  return { id: i.id, patientRef: i.patientRef, chairId: i.chairId, dentistId: i.dentistId, start: new Date(s).toISOString(), end: new Date(e).toISOString(), reason: i.reason.trim().slice(0, 300),
    ...(i.planId ? { planId: i.planId } : {}), itemIds: i.itemIds ?? [], procedureCodes: i.procedureCodes ?? [], state: newTracked(appointmentMachine, i.id) };
}
export function appointmentEvent(a: Appointment, e: AppointmentEvent, o: ApplyOptions): Appointment { return { ...a, state: applyEvent(appointmentMachine, a.state, e, o).entity }; }

/** A dentist cannot be in two places: overlapping live appointments of the same dentist are refused (chairs are guarded by the database too). */
export function dentistConflicts(live: readonly Pick<Appointment, "id" | "dentistId" | "start" | "end">[], next: Pick<Appointment, "id" | "dentistId" | "start" | "end">): string[] {
  return live.filter((a) => a.id !== next.id && a.dentistId === next.dentistId && Date.parse(a.start) < Date.parse(next.end) && Date.parse(next.start) < Date.parse(a.end)).map((a) => a.id);
}
export interface Slot { start: string; end: string }
/** Free slots on one chair inside [dayStart, dayEnd): on a step grid, long enough for `minutes` plus the turnover tail, never overlapping a booking. */
export function freeSlots(bookings: readonly ChairBooking[], dayStart: string, dayEnd: string, minutes: number, turnoverMinutes: number, stepMinutes = 15): Slot[] {
  if (!(minutes > 0 && stepMinutes > 0)) throw new DomainError("BAD_REQUEST", "minutes must be positive");
  const out: Slot[] = []; const ds = Date.parse(dayStart), de = Date.parse(dayEnd);
  for (let t = ds; t + minutes * 60_000 <= de; t += stepMinutes * 60_000) {
    const next: ChairBooking = { chairId: bookings[0]?.chairId ?? "-", appointmentRef: "probe", start: new Date(t).toISOString(), end: new Date(t + minutes * 60_000).toISOString() };
    if (!chairConflicts(bookings, next, turnoverMinutes).length) out.push({ start: next.start, end: next.end });
  }
  return out;
}
