import { DomainError } from "@kiorly/vertical-framework";

/** Dental chairs (operatories) and equipment. Appointments stay in Clinic (ADR-005); this checks chair use against them. */
export type ChairStatus = "ACTIVE" | "MAINTENANCE" | "OUT_OF_SERVICE";
export interface Chair { id: string; branchId: string; label: string; status: ChairStatus; capabilities: ("XRAY_INTRAORAL" | "SURGERY" | "PEDIATRIC" | "MICROSCOPE")[] }
export interface ChairBooking { chairId: string; appointmentRef: string; start: string; end: string }

export function chairConflicts(bookings: readonly ChairBooking[], next: ChairBooking, turnoverMinutes = 0): ChairBooking[] {
  const s = Date.parse(next.start); const e = Date.parse(next.end) + turnoverMinutes * 60_000;
  if (!(e > s)) throw new DomainError("SLOT_INVALID", "end must be after start");
  return bookings.filter((b) => b.chairId === next.chairId && b.appointmentRef !== next.appointmentRef && Date.parse(b.start) < e && Date.parse(b.end) + turnoverMinutes * 60_000 > s);
}
export function assignChair(chair: Chair, bookings: readonly ChairBooking[], next: ChairBooking, turnoverMinutes = 0): ChairBooking {
  if (chair.id !== next.chairId) throw new DomainError("CHAIR_MISMATCH", "wrong chair");
  if (chair.status !== "ACTIVE") throw new DomainError("CHAIR_UNAVAILABLE", `chair is ${chair.status}`);
  if (chairConflicts(bookings, next, turnoverMinutes).length) throw new DomainError("SLOT_UNAVAILABLE", "chair already booked (including turnover time)");
  return next;
}

export type EquipmentKind = "AUTOCLAVE" | "XRAY_INTRAORAL" | "OPG" | "CBCT" | "INTRAORAL_SCANNER" | "COMPRESSOR" | "SUCTION" | "CURING_LIGHT" | "HANDPIECE" | "APEX_LOCATOR";
const IONISING: ReadonlySet<EquipmentKind> = new Set(["XRAY_INTRAORAL", "OPG", "CBCT"]);
export interface Equipment {
  id: string; branchId: string; kind: EquipmentKind; serial: string; status: "ACTIVE" | "MAINTENANCE" | "OUT_OF_SERVICE";
  nextServiceDue?: string;
  /** For X-ray devices: the organisation's own radiation licence reference. Recorded, not verified by Kiorly. */
  radiationLicenceRef?: string;
}
export function equipmentUsable(e: Equipment, now: string): { usable: boolean; reasons: string[] } {
  const r: string[] = [];
  if (e.status !== "ACTIVE") r.push(`STATUS_${e.status}`);
  if (e.nextServiceDue && Date.parse(now) > Date.parse(e.nextServiceDue)) r.push("SERVICE_OVERDUE");
  if (IONISING.has(e.kind) && !e.radiationLicenceRef) r.push("RADIATION_LICENCE_NOT_RECORDED");
  return { usable: r.length === 0, reasons: r };
}
export function isIonising(kind: EquipmentKind): boolean { return IONISING.has(kind); }
