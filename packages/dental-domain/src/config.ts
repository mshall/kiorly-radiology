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
  /** No default: until the organisation's infection-control officer configures it, no sterilization cycle is released. */
  sterilization?: SterilizationPolicy;
}
export const DENTAL_CONFIG_DEFAULTS: DentalConfig = {
  numbering: "FDI", arabicDigits: false, currency: "EGP",
  perio: { pocketFlagMm: 4, deepPocketMm: 6, changeFlagMm: 2 },
  minorAgeYears: 21, imagingMaxAgeDays: 180, chairTurnoverMinutes: 15, defaultLabTurnaroundDays: 7,
};
export const NEEDS_HUMAN_CONFIG = ["minorAgeYears", "imagingMaxAgeDays", "perio", "sterilization"] as const;

export function validateDentalConfig(c: Partial<DentalConfig>): string[] {
  const o: string[] = [];
  if (c.numbering && !["FDI", "UNIVERSAL", "PALMER"].includes(c.numbering)) o.push("numbering");
  if (c.currency !== undefined && !/^[A-Z]{3}$/.test(c.currency)) o.push("currency ISO 4217");
  if (c.perio) { const p = c.perio; if (!(p.pocketFlagMm >= 3 && p.pocketFlagMm <= p.deepPocketMm && p.deepPocketMm <= 10 && p.changeFlagMm >= 1 && p.changeFlagMm <= 5)) o.push("perio thresholds"); }
  if (c.minorAgeYears !== undefined && !(Number.isInteger(c.minorAgeYears) && c.minorAgeYears >= 16 && c.minorAgeYears <= 21)) o.push("minorAgeYears 16 to 21");
  if (c.imagingMaxAgeDays !== undefined && !(c.imagingMaxAgeDays >= 1 && c.imagingMaxAgeDays <= 730)) o.push("imagingMaxAgeDays 1 to 730");
  if (c.chairTurnoverMinutes !== undefined && !(c.chairTurnoverMinutes >= 0 && c.chairTurnoverMinutes <= 120)) o.push("chairTurnoverMinutes 0 to 120");
  if (c.defaultLabTurnaroundDays !== undefined && !(c.defaultLabTurnaroundDays >= 1 && c.defaultLabTurnaroundDays <= 90)) o.push("defaultLabTurnaroundDays 1 to 90");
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
