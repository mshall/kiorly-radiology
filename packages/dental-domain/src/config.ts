import type { Numbering } from "./numbering.ts";
import type { PerioThresholds } from "./perio.ts";
import type { SterilizationPolicy } from "./sterilization.ts";

/**
 * Super-admin configuration (global, then market, then organisation; the most specific scope wins). Values marked NEEDS_HUMAN are
 * placeholders a qualified person must confirm; the defaults chosen are the more restrictive option. No prices live here.
 */
export interface DentalConfig {
  numbering: Numbering;
  arabicDigits: boolean;
  currency: string;
  perio: PerioThresholds;
  /** NEEDS_HUMAN (counsel): age below which a guardian accepts plans and consents. Default 21 is the restrictive choice. */
  minorAgeYears: number;
  /** NEEDS_HUMAN (dental lead): how old a linked imaging study may be to satisfy a "requires imaging" rule. */
  imagingMaxAgeDays: number;
  chairTurnoverMinutes: number;
  defaultLabTurnaroundDays: number;
  /** Recall intervals in days per kind; missing kinds use DEFAULT_RECALL_DAYS. */
  recallDays: Partial<Record<string, number>>;
  remindersEnabled: boolean;
  timezone: string;
  dayStartHour: number;
  dayEndHour: number;
  /** No default: until the organisation's infection-control officer configures it, no sterilization cycle is released. */
  sterilization?: SterilizationPolicy;
  /**
   * NEEDS_HUMAN (market pack / regulator list): controlled ingredient names that block a free-text prescription item (E16). Default empty: Kiorly never invents
   * a regulator list. Items flagged controlled or carrying a schedule are blocked regardless (@kiorex/erx-core).
   */
  controlledIngredients: string[];
  /** ADR-101: with dental.comms_via_hub on, shadow (the existing notifier sends, the hub gets dryRun requests) or primary (the hub sends). Default shadow. */
  commsHubMode?: "shadow" | "primary";
}
export const DENTAL_CONFIG_DEFAULTS: DentalConfig = {
  numbering: "FDI", arabicDigits: false, currency: "EGP",
  perio: { pocketFlagMm: 4, deepPocketMm: 6, changeFlagMm: 2 },
  minorAgeYears: 21, imagingMaxAgeDays: 180, chairTurnoverMinutes: 15, defaultLabTurnaroundDays: 7,
  recallDays: {}, remindersEnabled: true, timezone: "Africa/Cairo", dayStartHour: 9, dayEndHour: 21, controlledIngredients: [],
};
export const NEEDS_HUMAN_CONFIG = ["minorAgeYears", "imagingMaxAgeDays", "perio", "sterilization", "controlledIngredients"] as const;

export function validateDentalConfig(c: Partial<DentalConfig>): string[] {
  const o: string[] = [];
  if (c.numbering && !["FDI", "UNIVERSAL", "PALMER"].includes(c.numbering)) o.push("numbering");
  if (c.currency !== undefined && !/^[A-Z]{3}$/.test(c.currency)) o.push("currency ISO 4217");
  if (c.perio) { const p = c.perio; if (!(p.pocketFlagMm >= 3 && p.pocketFlagMm <= p.deepPocketMm && p.deepPocketMm <= 10 && p.changeFlagMm >= 1 && p.changeFlagMm <= 5)) o.push("perio thresholds"); }
  if (c.minorAgeYears !== undefined && !(Number.isInteger(c.minorAgeYears) && c.minorAgeYears >= 16 && c.minorAgeYears <= 21)) o.push("minorAgeYears 16 to 21");
  if (c.imagingMaxAgeDays !== undefined && !(c.imagingMaxAgeDays >= 1 && c.imagingMaxAgeDays <= 730)) o.push("imagingMaxAgeDays 1 to 730");
  if (c.chairTurnoverMinutes !== undefined && !(c.chairTurnoverMinutes >= 0 && c.chairTurnoverMinutes <= 120)) o.push("chairTurnoverMinutes 0 to 120");
  if (c.defaultLabTurnaroundDays !== undefined && !(c.defaultLabTurnaroundDays >= 1 && c.defaultLabTurnaroundDays <= 90)) o.push("defaultLabTurnaroundDays 1 to 90");
  if (c.timezone !== undefined) { try { new Intl.DateTimeFormat("en", { timeZone: c.timezone }); } catch { o.push("timezone"); } }
  if (c.dayStartHour !== undefined && !(Number.isInteger(c.dayStartHour) && c.dayStartHour >= 0 && c.dayStartHour <= 23)) o.push("dayStartHour 0 to 23");
  if (c.dayEndHour !== undefined && !(Number.isInteger(c.dayEndHour) && c.dayEndHour >= 1 && c.dayEndHour <= 24 && c.dayEndHour > (c.dayStartHour ?? 0))) o.push("dayEndHour after dayStartHour");
  if (c.recallDays) for (const [k, v] of Object.entries(c.recallDays)) if (!(Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 1100)) o.push(`recallDays.${k} 1 to 1100`);
  if (c.commsHubMode !== undefined && !["shadow", "primary"].includes(c.commsHubMode)) o.push("commsHubMode shadow or primary");
  if (c.controlledIngredients !== undefined && !(Array.isArray(c.controlledIngredients) && c.controlledIngredients.length <= 500 && c.controlledIngredients.every((w) => typeof w === "string" && w.trim().length >= 3 && w.length <= 80))) o.push("controlledIngredients: up to 500 names of 3 to 80 characters");
  if (c.sterilization) {
    const s = c.sterilization;
    if (!s.approvedBy?.trim()) o.push("sterilization policy needs the approving officer");
    if (!Object.keys(s.programs ?? {}).length) o.push("sterilization policy needs at least one program");
    if (!(s.packShelfLifeDays >= 1 && s.packShelfLifeDays <= 365)) o.push("packShelfLifeDays 1 to 365");
  }
  return o;
}
export function resolveDentalConfig(...layers: (Partial<DentalConfig> | undefined)[]): DentalConfig {
  return layers.reduce<DentalConfig>((acc, l) => ({ ...acc, ...(l ?? {}), perio: { ...acc.perio, ...(l?.perio ?? {}) } }), structuredClone(DENTAL_CONFIG_DEFAULTS));
}
