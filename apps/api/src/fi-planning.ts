import { fiBriefing, fiTwin, type fiActionCenter, type fiCommandCenter, type fiMetrics } from "@kiorex/engines";

/**
 * What sits on top of the shared Financial Intelligence records (V4.3 sections 38, 40 and 41): no double counting of verified value,
 * a briefing preview (never sent from here) and a what-if over a baseline taken from records, with every gap left unknown. Pure functions.
 */

/** The verified action that already counted one of these measurement sources, if any. */
export function alreadyCounted(item: fiActionCenter.ActionItem, all: readonly fiActionCenter.ActionItem[]): string | null {
  const key = (r: { sourceType: string; sourceId: string }) => `${r.sourceType}\u0000${r.sourceId}`;
  const mine = new Set((item.measurement?.sources ?? []).map(key));
  return all.find((o) => o.id !== item.id && o.status === "VERIFIED" && o.measurement?.sources.some((s) => mine.has(key(s))))?.id ?? null;
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Complete local days only: yesterday, or the seven days ending yesterday. `today` is the organisation's local date. */
export const briefingPeriod = (cadence: "daily" | "weekly", today: string) => ({ from: addDays(today, cadence === "daily" ? -1 : -7), to: addDays(today, -1) });

export function briefingPreview(center: fiCommandCenter.CommandCenter, cadence: "daily" | "weekly") {
  const s = center.sections;
  const findings = [...new Map([...s.moneyLost, ...s.waste, ...s.needsAttention].map((f) => [f.dedupeKey, f])).values()];
  const b = fiBriefing.buildBriefing({ cadence, locale: center.locale, scope: center.scope, metrics: s.howIsBusiness, findings, actions: s.actions });
  return { ...b, delivery: "NOT_SENT" as const };
}

const FIELDS = ["priceMinor", "demandUnits", "capacityUnits", "noShowBps", "variableCostPerUnitMinor", "fixedCostMinor", "settlementDelayDays"] as const;
type Field = (typeof FIELDS)[number];
const TYPES = ["PRICE", "STAFFING", "HOURS", "EQUIPMENT", "BRANCH", "INVENTORY", "NO_SHOW", "UTILISATION", "SUPPLIER_COST", "SETTLEMENT_DELAY"];

/** Price, volume and variable cost come from records only when those records are complete; the rest must be stated by the person asking. */
export function simulateFromRecords(
  records: { facts: readonly fiMetrics.FiFact[]; coverage: fiMetrics.Coverage },
  scope: fiMetrics.FiScope,
  input: { change?: unknown; assumptions?: unknown; variationBps?: unknown },
) {
  const change = input.change as Record<string, unknown> | null | undefined;
  if (!change || typeof change !== "object" || !TYPES.includes(change.type as string)) throw new RangeError("change.type is not a known scenario");
  for (const [k, v] of Object.entries(change)) if (k !== "type" && !(typeof v === "number" && Number.isSafeInteger(v))) throw new RangeError(`change.${k} must be a whole number`);
  const stated = (input.assumptions ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(stated)) if (!(FIELDS as readonly string[]).includes(k) || !(typeof v === "number" && Number.isSafeInteger(v) && v >= 0)) throw new RangeError(`assumptions.${k} is not a non-negative whole number of a known driver`);
  if (input.variationBps !== undefined && !Number.isSafeInteger(input.variationBps)) throw new RangeError("variationBps must be a whole number");

  const of = (kind: fiMetrics.FactKind) => records.facts.filter((f) => f.kind === kind && f.currency === scope.currency);
  const sum = (kind: fiMetrics.FactKind) => of(kind).reduce((a, f) => a + f.amountMinor, 0);
  const complete = (...kinds: fiMetrics.FactKind[]) => kinds.every((k) => records.coverage[k]?.status === "complete");
  const units = of("REVENUE_BOOKED").length;
  const fromRecords: Partial<Record<Field, number>> = {};
  if (units && complete("REVENUE_BOOKED", "DISCOUNT")) {
    fromRecords.demandUnits = units;
    fromRecords.priceMinor = Math.round((sum("REVENUE_BOOKED") - sum("DISCOUNT")) / units);
    if (complete("DIRECT_COST")) fromRecords.variableCostPerUnitMinor = Math.round(sum("DIRECT_COST") / units);
  }
  const value = (k: Field) => (stated[k] as number | undefined) ?? fromRecords[k] ?? null;
  const baseline: fiTwin.Baseline = {
    currency: scope.currency, asOf: scope.to, periodDays: Math.round((Date.parse(scope.to) - Date.parse(scope.from)) / 86_400_000) + 1,
    priceMinor: value("priceMinor"), demandUnits: value("demandUnits"), capacityUnits: value("capacityUnits"), noShowBps: value("noShowBps"),
    variableCostPerUnitMinor: value("variableCostPerUnitMinor"), fixedCostMinor: value("fixedCostMinor"), settlementDelayDays: value("settlementDelayDays"),
  };
  const sources = Object.fromEntries(FIELDS.map((k) => [k, stated[k] !== undefined ? "ASSUMPTION" : fromRecords[k] !== undefined ? "RECORDS" : "UNKNOWN"]));
  return { ...fiTwin.simulate(baseline, change as unknown as fiTwin.Change, input.variationBps as number | undefined), baselineInputs: baseline, baselineSources: sources };
}

/** The twelve complete calendar months before the month of `to`, oldest first. */
export function monthsBefore(to: string, n = 12): { month: string; from: string; to: string }[] {
  const y = Number(to.slice(0, 4)), m = Number(to.slice(5, 7)) - 1;
  return Array.from({ length: n }, (_, i) => {
    const first = new Date(Date.UTC(y, m - n + i, 1)), last = new Date(Date.UTC(y, m - n + i + 1, 0));
    return { month: first.toISOString().slice(0, 7), from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
  });
}

/** Units sold in a month, or null where the records for that month are not complete. */
export const unitsOf = (r: { facts: readonly fiMetrics.FiFact[]; coverage: fiMetrics.Coverage }, currency: string): number | null =>
  r.coverage.REVENUE_BOOKED?.status === "complete" ? r.facts.filter((f) => f.kind === "REVENUE_BOOKED" && f.currency === currency).length : null;

/**
 * The same change, month by month. Demand starts from the recent complete months and follows last year's shape only when all twelve
 * months are on record; the backtest says how far "next month = this month" has been off in the past. Capacity and fixed cost are per month.
 */
export function projectMonths(history: readonly { month: string; units: number | null }[], simulation: { baselineInputs: fiTwin.Baseline }, change: unknown, periods: number) {
  if (!Number.isSafeInteger(periods) || periods < 1 || periods > 12) throw new RangeError("periods must be 1 to 12");
  const known = history.filter((h): h is { month: string; units: number } => h.units !== null);
  const recent = known.slice(-3);
  const level = recent.length ? recent.reduce((a, h) => a + h.units, 0) / recent.length : null;
  const average = known.reduce((a, h) => a + h.units, 0) / (known.length || 1);
  const seasonal = known.length === 12 && average > 0;
  const errors = history.slice(1).flatMap((h, i) => { const prev = history[i]!.units; return prev !== null && h.units ? [Math.abs(prev - h.units) / h.units] : []; });
  const last = history[history.length - 1]!.month, y = Number(last.slice(0, 4)), m = Number(last.slice(5, 7)) - 1;
  const rows = Array.from({ length: periods }, (_, i) => {
    // the month after the last complete one is the month the question is asked in
    const first = new Date(Date.UTC(y, m + 1 + i, 1)), month = first.toISOString().slice(0, 7);
    const factor = seasonal ? known.find((h) => h.month.slice(5) === month.slice(5))!.units / average : 1;
    const demandUnits = level === null ? null : Math.round(level * factor);
    const c = change as { demandUnits?: number };
    const r = fiTwin.simulate(
      { ...simulation.baselineInputs, demandUnits, periodDays: new Date(Date.UTC(y, m + 2 + i, 0)).getUTCDate() },
      (typeof c.demandUnits === "number" ? { ...c, demandUnits: Math.round(c.demandUnits * factor) } : c) as fiTwin.Change,
    );
    return { month, demandUnits, baselineMarginMinor: r.baseline?.marginMinor ?? null, scenarioMarginMinor: r.scenario?.marginMinor ?? null };
  });
  return {
    periods: rows,
    seasonality: seasonal ? ("LAST_YEAR" as const) : ("NOT_ENOUGH_HISTORY" as const),
    backtest: errors.length >= 3 ? { months: errors.length, meanAbsErrorBps: Math.round((errors.reduce((a, e) => a + e, 0) / errors.length) * 10_000) } : null,
  };
}
