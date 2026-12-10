/**
 * Two finance settings an organisation can change, both reversible (delegated defaults, 10 Dec 2026): the leakage detector thresholds
 * (unset = the shared engine's defaults) and the ADR-113 cut-over month (unset = no accrual view). Pure checks.
 */
export interface FiThresholds { supplierRiseBps?: number; underusedBelowBps?: number }
const LIMITS: Record<keyof FiThresholds, number> = { supplierRiseBps: 100_000, underusedBelowBps: 10_000 };

export function parseThresholds(input: unknown): FiThresholds {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new RangeError("thresholds must be an object");
  const out: FiThresholds = {};
  for (const [k, v] of Object.entries(input)) {
    if (!Object.prototype.hasOwnProperty.call(LIMITS, k)) throw new RangeError(`unknown threshold ${k}`);
    if (v === null || v === undefined) continue;
    const max = LIMITS[k as keyof FiThresholds];
    if (!Number.isSafeInteger(v) || (v as number) < 0 || (v as number) > max) throw new RangeError(`${k} is a whole number from 0 to ${max} basis points`);
    out[k as keyof FiThresholds] = v as number;
  }
  return out;
}

/** A cut-over is the first day of a month that has not started. Until it starts it can be moved or removed; afterwards it stays (the past is not restated). */
export function checkCutover(current: string | null, next: unknown, today: string): string | null {
  if (current && current <= today) throw new RangeError("the cut-over month has started and cannot be changed");
  if (next === null || next === undefined || next === "") return null;
  if (typeof next !== "string" || !/^\d{4}-(0[1-9]|1[0-2])-01$/.test(next)) throw new RangeError("startsOn is the first day of a month (YYYY-MM-01)");
  if (next <= today) throw new RangeError("startsOn must be a month that has not started");
  return next;
}
