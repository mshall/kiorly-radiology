/**
 * Enterprise depth §29 (synthetic): exam room occupancy is independent of device id —
 * two different machines in the same room cannot be booked in overlapping windows.
 * Device-level rules remain in scheduling.ts (turnaround buffer, maintenance, etc.).
 */
import type { ModalityId } from "./modalities.ts";
import type { Equipment, Booking, SlotBlocker, Window } from "./scheduling.ts";
import { checkSlot } from "./scheduling.ts";
import { DomainError } from "./errors.ts";

export interface ExamRoom {
  id: string;
  branchId: string;
}

export interface RoomBooking {
  id: string;
  roomId: string;
  start: string;
  end: string;
  active: boolean;
}

export type RoomBlocker = "WRONG_BRANCH" | "INVALID_WINDOW" | "ROOM_CONFLICT";

const t = (s: string) => Date.parse(s);
const overlaps = (a: Window, b: Window) => t(a.start) < t(b.end) && t(b.start) < t(a.end);

export function checkRoomSlot(room: ExamRoom, w: Window, existing: readonly RoomBooking[], branchId: string): RoomBlocker[] {
  const b: RoomBlocker[] = [];
  if (!(t(w.start) < t(w.end))) return ["INVALID_WINDOW"];
  if (room.branchId !== branchId) b.push("WRONG_BRANCH");
  if (existing.some((x) => x.active && x.roomId === room.id && overlaps(x, w))) b.push("ROOM_CONFLICT");
  return b;
}

export type CombinedBlocker = SlotBlocker | RoomBlocker;

/** Hard constraints for device and room must all pass before a reservation is allowed. */
export function checkDeviceAndRoom(
  eq: Equipment,
  room: ExamRoom,
  modality: ModalityId,
  w: Window,
  deviceBookings: readonly Booking[],
  roomBookings: readonly RoomBooking[],
  staffQualifications: string[],
  branchId: string,
): CombinedBlocker[] {
  return [...checkSlot(eq, modality, w, [...deviceBookings], staffQualifications, branchId), ...checkRoomSlot(room, w, roomBookings, branchId)];
}

export class RoomSlotLedger {
  private roomBookings: RoomBooking[] = [];
  listRooms(): RoomBooking[] {
    return [...this.roomBookings];
  }
  reserveRoom(room: ExamRoom, w: Window, bookingId: string, branchId: string): RoomBooking {
    const existing = this.roomBookings.find((x) => x.id === bookingId);
    if (existing) return existing;
    const blockers = checkRoomSlot(room, w, this.roomBookings, branchId);
    if (blockers.length) throw new DomainError("ROOM_UNAVAILABLE", blockers.join(","));
    const bk: RoomBooking = { id: bookingId, roomId: room.id, start: w.start, end: w.end, active: true };
    this.roomBookings.push(bk);
    return bk;
  }
}