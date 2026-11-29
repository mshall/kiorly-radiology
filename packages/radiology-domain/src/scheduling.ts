import { DomainError } from "./errors.ts";
import { MODALITIES } from "./modalities.ts";
import type { ModalityId } from "./modalities.ts";

export type EquipmentStatus = "IN_SERVICE" | "OUT_OF_SERVICE" | "MAINTENANCE" | "QUARANTINED" | "DECOMMISSIONED";
export interface Window { start: string; end: string }
export interface Equipment { id: string; branchId: string; modalities: ModalityId[]; status: EquipmentStatus; maintenanceWindows: Window[]; requiredQualification: string | null; turnaroundMinutes: number }
export interface Booking { id: string; equipmentId: string; start: string; end: string; active: boolean }

const t = (s: string) => Date.parse(s);
const overlaps = (a: Window, b: Window) => t(a.start) < t(b.end) && t(b.start) < t(a.end);

export type SlotBlocker = "EQUIPMENT_NOT_IN_SERVICE" | "MODALITY_NOT_SUPPORTED" | "MAINTENANCE_WINDOW" | "BOOKING_CONFLICT" | "STAFF_NOT_QUALIFIED" | "INVALID_WINDOW" | "WRONG_BRANCH";

/**
 * Pure availability check. Administrative software never overrides a device safety state: out-of-service, quarantined
 * or maintenance equipment cannot be booked and there is no override flag. The persistence layer must back this with an
 * exclusion constraint so two concurrent requests cannot both win (backlog R-P0-4).
 */
export function checkSlot(eq: Equipment, modality: ModalityId, w: Window, existing: Booking[], staffQualifications: string[], branchId: string): SlotBlocker[] {
  const b: SlotBlocker[] = [];
  if (!(t(w.start) < t(w.end))) return ["INVALID_WINDOW"];
  if (eq.branchId !== branchId) b.push("WRONG_BRANCH");
  if (eq.status !== "IN_SERVICE") b.push("EQUIPMENT_NOT_IN_SERVICE");
  if (!eq.modalities.includes(modality) || !(modality in MODALITIES)) b.push("MODALITY_NOT_SUPPORTED");
  if (eq.maintenanceWindows.some((m) => overlaps(m, w))) b.push("MAINTENANCE_WINDOW");
  const padded: Window = { start: new Date(t(w.start) - eq.turnaroundMinutes * 60000).toISOString(), end: new Date(t(w.end) + eq.turnaroundMinutes * 60000).toISOString() };
  if (existing.some((x) => x.active && x.equipmentId === eq.id && overlaps(x, padded))) b.push("BOOKING_CONFLICT");
  if (eq.requiredQualification && !staffQualifications.includes(eq.requiredQualification)) b.push("STAFF_NOT_QUALIFIED");
  return b;
}

/** In-memory ledger that demonstrates the atomic check-and-reserve contract the database must honour. */
export class SlotLedger {
  private bookings: Booking[] = [];
  list(): Booking[] { return [...this.bookings]; }
  reserve(eq: Equipment, modality: ModalityId, w: Window, bookingId: string, staffQualifications: string[], branchId: string): Booking {
    const existing = this.bookings.find((x) => x.id === bookingId);
    if (existing) return existing; // idempotent on booking id
    const blockers = checkSlot(eq, modality, w, this.bookings, staffQualifications, branchId);
    if (blockers.length) throw new DomainError("SLOT_UNAVAILABLE", blockers.join(","));
    const bk: Booking = { id: bookingId, equipmentId: eq.id, start: w.start, end: w.end, active: true };
    this.bookings.push(bk);
    return bk;
  }
  release(bookingId: string): void { this.bookings = this.bookings.map((b) => (b.id === bookingId ? { ...b, active: false } : b)); }
  /** Equipment breakdown: every active future booking on it needs rescheduling; returns their ids. */
  breakdown(equipmentId: string, now: string): string[] {
    return this.bookings.filter((b) => b.active && b.equipmentId === equipmentId && t(b.end) > t(now)).map((b) => b.id);
  }
}
