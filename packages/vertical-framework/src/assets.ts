/**
 * S11 equipment register, preventive maintenance and calibration, downtime log, KVF `assets` (KVF 1.4; Radiology `machines.ts` and Dental
 * `resources.ts` keep their own rows and adopt this core in wave 2). A machine that is down, or whose required calibration has lapsed, is not
 * bookable: `blockingIntervals` hands the scheduler (S01) the intervals to keep free. The register never claims a device is validated or certified;
 * it records what the organisation entered (vendor service reports stay documents).
 */
import { DomainError } from "./errors.ts";
import type { Interval } from "./scheduling.ts";

const bad = (m: string) => new DomainError("INVALID_INPUT", m);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export type MaintenanceKind = "SERVICE" | "CALIBRATION" | "SAFETY_TEST" | "QA";
export interface MaintenanceSchedule { kind: MaintenanceKind; everyDays: number; lastDoneOn?: string; warnDays?: number; /** A lapsed item blocks bookings (calibration of an X-ray unit, autoclave validation). */ blocksWhenLapsed?: boolean }
export interface Equipment { assetRef: string; orgRef: string; branchRef: string; name: string; category: string; serialNumber?: string; resourceRefs: string[]; schedules: MaintenanceSchedule[]; retiredOn?: string }
export interface Downtime { downtimeId: string; assetRef: string; startsAt: string; endsAt?: string; reason: string; recordedBy: string }

export function checkEquipment(e: Equipment): void {
  if (!e.assetRef || !e.orgRef || !e.branchRef || !e.name?.trim()) throw bad("assetRef, orgRef, branchRef and name are required");
  for (const s of e.schedules) {
    if (!Number.isInteger(s.everyDays) || s.everyDays < 1 || s.everyDays > 3650) throw bad("a schedule repeats every 1 to 3650 days");
    if (s.lastDoneOn !== undefined && !DAY.test(s.lastDoneOn)) throw bad("lastDoneOn must be YYYY-MM-DD");
    if (s.warnDays !== undefined && (!Number.isInteger(s.warnDays) || s.warnDays < 0 || s.warnDays > 365)) throw bad("warnDays must be 0 to 365");
  }
  if (new Set(e.schedules.map((s) => s.kind)).size !== e.schedules.length) throw bad("one schedule per kind");
}

export type DueState = "OK" | "DUE_SOON" | "OVERDUE" | "NEVER_DONE";
/** Each schedule's next due date and state on `today`. */
export function maintenanceDue(e: Equipment, today: string): { kind: MaintenanceKind; nextDue: string | null; state: DueState; blocks: boolean }[] {
  if (!DAY.test(today)) throw bad("today must be YYYY-MM-DD");
  return e.schedules.map((s) => {
    if (!s.lastDoneOn) return { kind: s.kind, nextDue: null, state: "NEVER_DONE" as const, blocks: !!s.blocksWhenLapsed };
    const next = addDays(s.lastDoneOn, s.everyDays);
    const state: DueState = today > next ? "OVERDUE" : today >= addDays(next, -(s.warnDays ?? 14)) ? "DUE_SOON" : "OK";
    return { kind: s.kind, nextDue: next, state, blocks: !!s.blocksWhenLapsed && state === "OVERDUE" };
  });
}
/** Records a done maintenance item (the next due date follows from it). A date in the future is refused. */
export function recordMaintenance(e: Equipment, kind: MaintenanceKind, doneOn: string, today: string): Equipment {
  if (!DAY.test(doneOn) || doneOn > today) throw bad("the date done must be today or earlier");
  if (!e.schedules.some((s) => s.kind === kind)) throw new DomainError("NOT_FOUND", `no ${kind} schedule on this equipment`);
  return { ...e, schedules: e.schedules.map((s) => (s.kind === kind ? { ...s, lastDoneOn: doneOn } : s)) };
}
export function openDowntime(d: Omit<Downtime, "endsAt">, existing: readonly Downtime[]): Downtime {
  if (!d.reason?.trim()) throw bad("a reason is required");
  if (!Number.isFinite(Date.parse(d.startsAt))) throw bad("startsAt must be an ISO date-time");
  if (existing.some((x) => x.assetRef === d.assetRef && !x.endsAt)) throw new DomainError("ALREADY_DOWN", "this equipment already has open downtime");
  return { ...d, reason: d.reason.trim() };
}
export function closeDowntime(d: Downtime, endsAt: string): Downtime {
  if (d.endsAt) throw new DomainError("INVALID_TRANSITION", "downtime already closed");
  if (!(Date.parse(endsAt) > Date.parse(d.startsAt))) throw bad("the end must be after the start");
  return { ...d, endsAt };
}
/**
 * Intervals the scheduler must keep free for the equipment's resources in [from, to): open or past downtime, and the whole window when a blocking
 * schedule has lapsed (or a retired machine).
 */
export function blockingIntervals(e: Equipment, downtime: readonly Downtime[], w: { from: string; to: string; today: string }): Interval[] {
  if (e.retiredOn && e.retiredOn <= w.today) return [{ startsAt: w.from, endsAt: w.to }];
  if (maintenanceDue(e, w.today).some((m) => m.blocks)) return [{ startsAt: w.from, endsAt: w.to }];
  return downtime.filter((d) => d.assetRef === e.assetRef && Date.parse(d.startsAt) < Date.parse(w.to) && (!d.endsAt || Date.parse(d.endsAt) > Date.parse(w.from)))
    .map((d) => ({ startsAt: d.startsAt, endsAt: d.endsAt ?? w.to }));
}
