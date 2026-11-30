import { DomainError } from "./errors.ts";

/**
 * KVF 1.2 "multi-session-plans": phased plan items, each needing one or more sessions, with dependencies between items.
 * Pure structure and progress; the vertical decides what an item is, who may start it and what it costs.
 * Booking the sessions stays with the booking engine (Clinic is the system of record for appointments, ADR-005).
 */
export type PlanItemStatus = "PLANNED" | "IN_PROGRESS" | "DONE" | "DEFERRED" | "CANCELLED";
export interface PlanItemCore { id: string; phase: number; sessionsPlanned: number; sessionsDone: number; dependsOn: readonly string[]; status: PlanItemStatus }

export function validatePlanItems(items: readonly PlanItemCore[]): string[] {
  const out: string[] = []; const ids = new Set<string>();
  for (const i of items) {
    if (ids.has(i.id)) out.push(`duplicate item ${i.id}`); ids.add(i.id);
    if (!Number.isInteger(i.phase) || i.phase < 1) out.push(`${i.id}: phase must be a positive integer`);
    if (!Number.isInteger(i.sessionsPlanned) || i.sessionsPlanned < 1) out.push(`${i.id}: sessionsPlanned must be at least 1`);
    if (i.sessionsDone < 0 || i.sessionsDone > i.sessionsPlanned) out.push(`${i.id}: sessionsDone out of range`);
  }
  for (const i of items) for (const d of i.dependsOn) { if (!ids.has(d)) out.push(`${i.id}: unknown dependency ${d}`); if (d === i.id) out.push(`${i.id}: depends on itself`); }
  try { planOrder(items); } catch (e) { out.push((e as Error).message); }
  return out;
}

/** Dependency order (Kahn), ties broken by phase then id. Throws on a cycle. */
export function planOrder(items: readonly PlanItemCore[]): string[] {
  const by = new Map(items.map((i) => [i.id, i])); const indeg = new Map(items.map((i) => [i.id, i.dependsOn.filter((d) => by.has(d)).length]));
  const order: string[] = [];
  const ready = () => items.filter((i) => indeg.get(i.id) === 0 && !order.includes(i.id)).sort((a, b) => a.phase - b.phase || a.id.localeCompare(b.id));
  for (let r = ready(); r.length; r = ready()) {
    const n = r[0] as PlanItemCore; order.push(n.id);
    for (const i of items) if (i.dependsOn.includes(n.id)) indeg.set(i.id, (indeg.get(i.id) ?? 0) - 1);
  }
  if (order.length !== items.length) throw new DomainError("PLAN_CYCLE", "plan items have a dependency cycle");
  return order;
}

/** Items that may be worked on now: not finished, not cancelled or deferred, every dependency DONE (a CANCELLED dependency blocks). */
export function readyItems<T extends PlanItemCore>(items: readonly T[]): T[] {
  const by = new Map(items.map((i) => [i.id, i]));
  return items.filter((i) => (i.status === "PLANNED" || i.status === "IN_PROGRESS") && i.dependsOn.every((d) => by.get(d)?.status === "DONE"));
}

export function blockingDependencies(items: readonly PlanItemCore[], id: string): string[] {
  const by = new Map(items.map((i) => [i.id, i])); const it = by.get(id);
  if (!it) throw new DomainError("NOT_FOUND", `plan item ${id}`);
  return it.dependsOn.filter((d) => by.get(d)?.status !== "DONE");
}

/** Records one completed session of an item; the item becomes DONE on its last planned session. */
export function recordSession<T extends PlanItemCore>(items: readonly T[], id: string): T[] {
  const blocking = blockingDependencies(items, id);
  if (blocking.length) throw new DomainError("DEPENDENCY_NOT_DONE", `blocked by ${blocking.join(", ")}`);
  return items.map((i) => {
    if (i.id !== id) return i;
    if (i.status !== "PLANNED" && i.status !== "IN_PROGRESS") throw new DomainError("ITEM_NOT_ACTIVE", `${id} is ${i.status}`);
    const done = i.sessionsDone + 1;
    return { ...i, sessionsDone: done, status: done >= i.sessionsPlanned ? "DONE" : "IN_PROGRESS" };
  });
}

export interface PlanProgress { items: number; itemsDone: number; sessionsPlanned: number; sessionsDone: number; percent: number }
/** Progress over active items (cancelled and deferred items are excluded). */
export function planProgress(items: readonly PlanItemCore[]): PlanProgress {
  const act = items.filter((i) => i.status !== "CANCELLED" && i.status !== "DEFERRED");
  const sp = act.reduce((a, i) => a + i.sessionsPlanned, 0); const sd = act.reduce((a, i) => a + i.sessionsDone, 0);
  return { items: act.length, itemsDone: act.filter((i) => i.status === "DONE").length, sessionsPlanned: sp, sessionsDone: sd, percent: sp ? Math.floor((sd * 100) / sp) : 0 };
}
