/**
 * The centre's own cost rates per performed examination, by modality ("default" applies to the rest). There are no built-in values:
 * a modality without a rate has an unknown cost, never a zero one.
 */
export interface CostInputs { readingFeeMinor?: Record<string, number>; equipmentCostMinor?: Record<string, number>; downtimeCostPerHourMinor?: Record<string, number> }
const KEYS = ["readingFeeMinor", "equipmentCostMinor", "downtimeCostPerHourMinor"] as const;

export function parseCostInputs(value: unknown): CostInputs {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RangeError("cost inputs are an object");
  const out: CostInputs = {};
  for (const [key, table] of Object.entries(value)) {
    if (!(KEYS as readonly string[]).includes(key)) throw new RangeError(`unknown cost input ${key}`);
    if (!table || typeof table !== "object" || Array.isArray(table)) throw new RangeError(`${key} maps a modality to an amount`);
    for (const amount of Object.values(table)) if (!Number.isSafeInteger(amount) || (amount as number) < 0) throw new RangeError(`${key} amounts are whole minor units, zero or more`);
    out[key as (typeof KEYS)[number]] = table as Record<string, number>;
  }
  return out;
}

export const rateFor = (table: Record<string, number> | undefined, modality: string | null): number | null =>
  table ? (modality !== null && Object.hasOwn(table, modality) ? table[modality]! : Object.hasOwn(table, "default") ? table.default! : null) : null;
