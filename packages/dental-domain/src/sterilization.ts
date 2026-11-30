import { DomainError } from "@kiorly/vertical-framework";

/**
 * Sterilization and instrument traceability. These are SAFETY CONTROLS (ADR-025): never a feature flag, never switchable.
 * Release parameters come from the organisation's infection-control policy (configured and signed off by its own officer);
 * with no policy configured, nothing is released (fail-safe). The engine records and enforces; it does not certify a device.
 */
export type Indicator = "PASS" | "FAIL" | "NOT_USED";
export type BiResult = "NOT_TESTED" | "PENDING" | "PASS" | "FAIL";
export interface SterilizerCycle {
  id: string; sterilizerId: string; cycleNumber: number; program: string; startedAt: string; operatorId: string;
  measured: { temperatureC: number; holdMinutes: number; pressureKpa?: number };
  chemicalIndicator: Indicator; biologicalIndicator: BiResult; bowieDick?: "PASS" | "FAIL";
}
export interface SterilizationPolicy {
  /** Per program: minimum temperature and hold time, as set by the organisation's infection-control policy. */
  programs: Record<string, { minTemperatureC: number; minHoldMinutes: number; requiresBowieDick?: boolean }>;
  requireChemicalIndicator: boolean;
  requireBiPassBeforeRelease: boolean;
  packShelfLifeDays: number;
  approvedBy: string;
}
export type CycleDecision = "RELEASED" | "QUARANTINED" | "FAILED";

export function decideCycle(c: SterilizerCycle, policy: SterilizationPolicy | undefined): { decision: CycleDecision; reasons: string[] } {
  const r: string[] = [];
  if (c.chemicalIndicator === "FAIL") r.push("CHEMICAL_INDICATOR_FAILED");
  if (c.biologicalIndicator === "FAIL") r.push("BIOLOGICAL_INDICATOR_FAILED");
  if (c.bowieDick === "FAIL") r.push("BOWIE_DICK_FAILED");
  if (!policy) return { decision: r.length ? "FAILED" : "QUARANTINED", reasons: [...r, ...(r.length ? [] : ["NO_POLICY_CONFIGURED"])] };
  const prog = policy.programs[c.program];
  if (!prog) r.push("PROGRAM_NOT_IN_POLICY");
  else {
    if (c.measured.temperatureC < prog.minTemperatureC) r.push("TEMPERATURE_BELOW_POLICY");
    if (c.measured.holdMinutes < prog.minHoldMinutes) r.push("HOLD_TIME_BELOW_POLICY");
  }
  const failed = r.some((x) => /FAILED|BELOW_POLICY/.test(x));
  if (failed) return { decision: "FAILED", reasons: r };
  if (r.length) return { decision: "QUARANTINED", reasons: r };
  if (prog?.requiresBowieDick && c.bowieDick !== "PASS") return { decision: "QUARANTINED", reasons: ["BOWIE_DICK_MISSING"] };
  if (policy.requireChemicalIndicator && c.chemicalIndicator !== "PASS") return { decision: "QUARANTINED", reasons: ["CHEMICAL_INDICATOR_MISSING"] };
  if (policy.requireBiPassBeforeRelease && c.biologicalIndicator !== "PASS") return { decision: "QUARANTINED", reasons: ["BIOLOGICAL_INDICATOR_PENDING"] };
  return { decision: "RELEASED", reasons: [] };
}

export interface InstrumentPack { id: string; label: string; cycleId: string; packedAt: string; expiresAt: string; usedFor?: { visitRef: string; patientRef: string; at: string; by: string } }

export function packPack(i: { id: string; label: string; cycle: SterilizerCycle; packedAt: string; policy: SterilizationPolicy }): InstrumentPack {
  const exp = new Date(Date.parse(i.packedAt) + i.policy.packShelfLifeDays * 86_400_000).toISOString();
  return { id: i.id, label: i.label, cycleId: i.cycle.id, packedAt: i.packedAt, expiresAt: exp };
}

/** Links a pack to a patient visit. Refused if the cycle is not released, the pack expired, or it was already used. */
export function usePack(p: InstrumentPack, cycle: SterilizerCycle, policy: SterilizationPolicy | undefined, use: { visitRef: string; patientRef: string; at: string; by: string }): InstrumentPack {
  if (cycle.id !== p.cycleId) throw new DomainError("CYCLE_MISMATCH", "pack belongs to another cycle");
  const d = decideCycle(cycle, policy);
  if (d.decision !== "RELEASED") throw new DomainError("PACK_NOT_RELEASED", `cycle ${d.decision}: ${d.reasons.join(",")}`);
  if (Date.parse(use.at) > Date.parse(p.expiresAt)) throw new DomainError("PACK_EXPIRED", "reprocess the pack");
  if (p.usedFor) throw new DomainError("PACK_ALREADY_USED", "a used pack is reprocessed before reuse");
  return { ...p, usedFor: use };
}

/**
 * After a biological-indicator failure: every pack processed on the same sterilizer since the last passing BI (inclusive of the
 * failed cycle) is recalled, and each patient visit those packs were used for is listed for the clinical lead to follow up.
 */
export function recallAfterBiFailure(failed: SterilizerCycle, cycles: readonly SterilizerCycle[], packs: readonly InstrumentPack[]) {
  if (failed.biologicalIndicator !== "FAIL") throw new DomainError("NOT_A_BI_FAILURE", "recall starts from a failed biological indicator");
  const same = cycles.filter((c) => c.sterilizerId === failed.sterilizerId).sort((a, b) => a.cycleNumber - b.cycleNumber);
  const lastPass = [...same].reverse().find((c) => c.cycleNumber < failed.cycleNumber && c.biologicalIndicator === "PASS");
  const affected = new Set(same.filter((c) => c.cycleNumber > (lastPass?.cycleNumber ?? -Infinity) && c.cycleNumber <= failed.cycleNumber).map((c) => c.id));
  const recalled = packs.filter((p) => affected.has(p.cycleId));
  return { affectedCycles: [...affected], recalledPacks: recalled.filter((p) => !p.usedFor).map((p) => p.id), exposedVisits: recalled.filter((p) => p.usedFor).map((p) => ({ packId: p.id, visitRef: p.usedFor!.visitRef, patientRef: p.usedFor!.patientRef })) };
}
