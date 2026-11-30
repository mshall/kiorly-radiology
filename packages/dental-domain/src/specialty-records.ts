import { DomainError, applyEvent, newTracked } from "@kiorly/vertical-framework";
import type { MachineDef, Tracked, ApplyOptions } from "@kiorly/vertical-framework";
import { toothInfo } from "./numbering.ts";
import { isToothAbsent } from "./odontogram.ts";
import type { DentalExam } from "./odontogram.ts";

// ---------- Endodontics: per-canal working length ----------
export type Canal = "MAIN" | "MB" | "MB2" | "DB" | "P" | "M" | "D" | "ML" | "DL" | "B" | "L";
export interface CanalRecord { canal: Canal; workingLengthMm: number; referencePoint: string; method: "APEX_LOCATOR" | "RADIOGRAPH" | "BOTH"; masterApicalFile?: string }
export interface EndoRecord { tooth: number; canals: CanalRecord[]; obturation?: { technique: string; sealer: string; at: string }; by: string }
export function validateEndo(r: EndoRecord): string[] {
  const out: string[] = [];
  try { toothInfo(r.tooth); } catch { return [`invalid tooth ${r.tooth}`]; }
  if (!r.canals.length) out.push("at least one canal");
  const names = r.canals.map((c) => c.canal); if (new Set(names).size !== names.length) out.push("each canal once");
  for (const c of r.canals) {
    if (!(c.workingLengthMm >= 5 && c.workingLengthMm <= 35)) out.push(`${c.canal}: working length 5 to 35 mm`);
    if (!c.referencePoint?.trim()) out.push(`${c.canal}: reference point required`);
  }
  if (r.obturation && r.canals.some((c) => !c.masterApicalFile)) out.push("obturation needs a master apical file for every canal");
  return out;
}

// ---------- Implantology: traceable implant record and site machine ----------
export type ImplantStage = "PLANNED" | "PLACED" | "HEALING" | "UNCOVERED" | "RESTORED" | "FAILED" | "REMOVED";
export type ImplantEvent = "place" | "heal" | "uncover" | "restore" | "fail" | "remove";
export const IMPLANT_STAGES: readonly ImplantStage[] = ["PLANNED", "PLACED", "HEALING", "UNCOVERED", "RESTORED", "FAILED", "REMOVED"];
export const implantSiteMachine: MachineDef<ImplantStage, ImplantEvent> = {
  name: "dental-implant-site", initial: "PLANNED", terminal: ["REMOVED"],
  transitions: {
    PLANNED: { place: "PLACED" }, PLACED: { heal: "HEALING", restore: "RESTORED", fail: "FAILED" }, HEALING: { uncover: "UNCOVERED", fail: "FAILED" },
    UNCOVERED: { restore: "RESTORED", fail: "FAILED" }, RESTORED: { fail: "FAILED" }, FAILED: { remove: "REMOVED" },
  },
};
export interface ImplantFixture { manufacturer: string; system: string; reference: string; lot: string; diameterMm: number; lengthMm: number; insertionTorqueNcm?: number; isq?: number }
export interface ImplantSite { id: string; patientRef: string; tooth: number; fixture?: ImplantFixture; graftLots: string[]; stage: Tracked<ImplantStage> }
export function planImplant(id: string, patientRef: string, tooth: number, exam: DentalExam | undefined): ImplantSite {
  if (toothInfo(tooth).primary) throw new DomainError("IMPLANT_SITE", "implants are not placed at primary tooth positions");
  if (!isToothAbsent(exam, tooth)) throw new DomainError("IMPLANT_SITE", "the site must be charted MISSING in a signed exam (or extracted first)");
  return { id, patientRef, tooth, graftLots: [], stage: newTracked(implantSiteMachine, id) };
}
export function validateFixture(f: ImplantFixture): string[] {
  const o: string[] = [];
  for (const k of ["manufacturer", "system", "reference", "lot"] as const) if (!f[k]?.trim()) o.push(`${k} required (traceability)`);
  if (!(f.diameterMm >= 2.5 && f.diameterMm <= 7)) o.push("diameter 2.5 to 7 mm");
  if (!(f.lengthMm >= 5 && f.lengthMm <= 20)) o.push("length 5 to 20 mm");
  if (f.insertionTorqueNcm !== undefined && !(f.insertionTorqueNcm >= 0 && f.insertionTorqueNcm <= 100)) o.push("torque 0 to 100 Ncm");
  if (f.isq !== undefined && !(Number.isInteger(f.isq) && f.isq >= 1 && f.isq <= 99)) o.push("ISQ 1 to 99");
  return o;
}
/** Placement records the fixture (manufacturer, reference and lot are mandatory for recall traceability). */
export function placeImplant(s: ImplantSite, f: ImplantFixture, o: ApplyOptions): ImplantSite {
  const issues = validateFixture(f); if (issues.length) throw new DomainError("FIXTURE_INVALID", issues.join("; "));
  return { ...s, fixture: f, stage: applyEvent(implantSiteMachine, s.stage, "place", o).entity };
}
export function implantEvent(s: ImplantSite, e: Exclude<ImplantEvent, "place">, o: ApplyOptions): ImplantSite {
  if (e === "fail" && !o.note?.trim()) throw new DomainError("REASON_REQUIRED", "record why the implant failed");
  return { ...s, stage: applyEvent(implantSiteMachine, s.stage, e, o).entity };
}
/** Field-safety recall: every implant site carrying a given manufacturer lot. */
export function sitesWithLot(sites: readonly ImplantSite[], manufacturer: string, lot: string): string[] { return sites.filter((s) => s.fixture?.manufacturer === manufacturer && s.fixture.lot === lot).map((s) => s.id); }

// ---------- Orthodontics: case machine and appliance progress ----------
export type OrthoState = "RECORDS" | "PLANNING" | "ACTIVE" | "RETENTION" | "CLOSED" | "DISCONTINUED";
export type OrthoEvent = "records_done" | "start_active" | "debond" | "close" | "discontinue";
export const ORTHO_STATES: readonly OrthoState[] = ["RECORDS", "PLANNING", "ACTIVE", "RETENTION", "CLOSED", "DISCONTINUED"];
export const orthoCaseMachine: MachineDef<OrthoState, OrthoEvent> = {
  name: "dental-ortho-case", initial: "RECORDS", terminal: ["CLOSED", "DISCONTINUED"],
  transitions: { RECORDS: { records_done: "PLANNING", discontinue: "DISCONTINUED" }, PLANNING: { start_active: "ACTIVE", discontinue: "DISCONTINUED" }, ACTIVE: { debond: "RETENTION", discontinue: "DISCONTINUED" }, RETENTION: { close: "CLOSED" } },
};
export interface OrthoCase { id: string; patientRef: string; appliance: "FIXED" | "ALIGNER" | "REMOVABLE" | "FUNCTIONAL"; alignersTotal?: number; currentAligner?: number; records: string[]; state: Tracked<OrthoState> }
export const ORTHO_REQUIRED_RECORDS = ["photos", "impressions-or-scan", "ceph-or-opg"] as const;
export function openOrthoCase(id: string, patientRef: string, appliance: OrthoCase["appliance"], alignersTotal?: number): OrthoCase {
  if (appliance === "ALIGNER" && !(Number.isInteger(alignersTotal) && (alignersTotal as number) > 0)) throw new DomainError("ALIGNERS_TOTAL", "aligner cases need the planned number of aligners");
  return { id, patientRef, appliance, ...(appliance === "ALIGNER" ? { alignersTotal, currentAligner: 0 } : {}), records: [], state: newTracked(orthoCaseMachine, id) };
}
export function orthoEvent(c: OrthoCase, e: OrthoEvent, o: ApplyOptions): OrthoCase {
  if (e === "records_done") { const miss = ORTHO_REQUIRED_RECORDS.filter((r) => !c.records.includes(r)); if (miss.length) throw new DomainError("RECORDS_MISSING", miss.join(",")); }
  if (e === "discontinue" && !o.note?.trim()) throw new DomainError("REASON_REQUIRED", "record why treatment was discontinued");
  return { ...c, state: applyEvent(orthoCaseMachine, c.state, e, o).entity };
}
export function advanceAligner(c: OrthoCase): OrthoCase {
  if (c.appliance !== "ALIGNER" || c.state.state !== "ACTIVE") throw new DomainError("NOT_ACTIVE_ALIGNER", "only an active aligner case advances");
  if ((c.currentAligner ?? 0) >= (c.alignersTotal ?? 0)) throw new DomainError("ALIGNERS_EXHAUSTED", "all planned aligners issued; refine the plan (new lab work order)");
  return { ...c, currentAligner: (c.currentAligner ?? 0) + 1 };
}

// ---------- Pediatric ----------
/** Frankl behaviour rating 1 (definitely negative) to 4 (definitely positive), recorded by the dentist. */
export interface PediatricVisit { behaviourFrankl: 1 | 2 | 3 | 4; cariesRiskByClinician: "LOW" | "MODERATE" | "HIGH"; guardianPresent: boolean; guardianRef?: string }
export function validatePediatricVisit(v: PediatricVisit): string[] {
  const o: string[] = [];
  if (![1, 2, 3, 4].includes(v.behaviourFrankl)) o.push("Frankl rating 1 to 4");
  if (!v.guardianPresent || !v.guardianRef) o.push("a guardian is recorded for every pediatric visit");
  return o;
}
export function isMinor(birthDate: string, now: string, minorAgeYears: number): boolean {
  const b = new Date(birthDate); const n = new Date(now);
  let age = n.getUTCFullYear() - b.getUTCFullYear(); const m = n.getUTCMonth() - b.getUTCMonth();
  if (m < 0 || (m === 0 && n.getUTCDate() < b.getUTCDate())) age--;
  return age < minorAgeYears;
}

// ---------- Oral surgery ----------
export interface AnaesthesiaUse { agent: string; cartridges: number; lot: string }
export interface SurgeryRecord { teeth: number[]; asaClassByClinician: 1 | 2 | 3 | 4 | 5 | 6; consentRef: string; anaesthesia: AnaesthesiaUse[]; postOpInstructionsGiven: boolean; biopsySent?: { pathologyOrderRef: string } }
export function validateSurgery(r: SurgeryRecord): string[] {
  const o: string[] = [];
  for (const t of r.teeth) { try { toothInfo(t); } catch { o.push(`invalid tooth ${t}`); } }
  if (!r.consentRef) o.push("written consent required");
  if (![1, 2, 3, 4, 5, 6].includes(r.asaClassByClinician)) o.push("ASA class recorded by the clinician (1 to 6)");
  for (const a of r.anaesthesia) { if (!a.lot?.trim()) o.push(`${a.agent}: lot required`); if (!(Number.isInteger(a.cartridges) && a.cartridges > 0)) o.push(`${a.agent}: cartridges`); }
  if (!r.postOpInstructionsGiven) o.push("post-operative instructions must be given and recorded");
  return o;
}
