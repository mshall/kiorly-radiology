import { DomainError, newDraft, setSite, signSnapshot, amend as amendSnapshot, diffSnapshots } from "@kiorly/vertical-framework";
import type { ChartSnapshot } from "@kiorly/vertical-framework";
import { belongsTo, successorOf, toothInfo, validSurfaces } from "./numbering.ts";
import type { Dentition, Surface } from "./numbering.ts";

/**
 * Odontogram: what is in the mouth at an examination (existing state). Needed treatment is a treatment plan, never a chart finding.
 * Snapshots are versioned and sealed through KVF specialty-charting; site key = FDI number as a string.
 */
export type SurfaceCondition = "CARIES" | "RESTORATION" | "SEALANT" | "FRACTURE" | "WEAR";
export type ToothCondition = "CROWN" | "VENEER" | "ROOT_CANAL_TREATED" | "IMPLANT" | "PONTIC" | "MISSING" | "UNERUPTED" | "PARTIALLY_ERUPTED" | "IMPACTED" | "RETAINED_ROOT" | "PERIAPICAL_LESION" | "DISCOLORATION";
export type Condition = SurfaceCondition | ToothCondition;
export const SURFACE_CONDITIONS: readonly SurfaceCondition[] = ["CARIES", "RESTORATION", "SEALANT", "FRACTURE", "WEAR"];
export const TOOTH_CONDITIONS: readonly ToothCondition[] = ["CROWN", "VENEER", "ROOT_CANAL_TREATED", "IMPLANT", "PONTIC", "MISSING", "UNERUPTED", "PARTIALLY_ERUPTED", "IMPACTED", "RETAINED_ROOT", "PERIAPICAL_LESION", "DISCOLORATION"];
export type Material = "AMALGAM" | "COMPOSITE" | "GIC" | "CERAMIC" | "ZIRCONIA" | "PFM" | "GOLD" | "TEMPORARY" | "OTHER";

export interface ToothFinding { condition: Condition; surfaces?: Surface[]; material?: Material; note?: string }
export type OdontogramSnapshot = ChartSnapshot<ToothFinding>;

/** A tooth that is absent from the mouth: nothing can be charted on its surfaces. */
const ABSENT: ReadonlySet<Condition> = new Set(["MISSING", "UNERUPTED", "IMPACTED"]);
const NEEDS_MATERIAL: ReadonlySet<Condition> = new Set(["RESTORATION", "CROWN"]);

export function validateToothFindings(fdi: number, dentition: Dentition, findings: readonly ToothFinding[]): string[] {
  const out: string[] = [];
  let info; try { info = toothInfo(fdi); } catch { return [`${fdi}: not a tooth`]; }
  if (!belongsTo(fdi, dentition)) out.push(`${fdi}: not part of ${dentition} dentition`);
  const valid = new Set(validSurfaces(fdi)); const conds = findings.map((f) => f.condition);
  for (const f of findings) {
    const isSurface = (SURFACE_CONDITIONS as readonly string[]).includes(f.condition);
    if (!isSurface && !(TOOTH_CONDITIONS as readonly string[]).includes(f.condition)) { out.push(`${fdi}: unknown condition ${String(f.condition)}`); continue; }
    if (isSurface) {
      if (!f.surfaces?.length) out.push(`${fdi}: ${f.condition} needs at least one surface`);
      for (const s of f.surfaces ?? []) if (!valid.has(s)) out.push(`${fdi}: surface ${s} does not exist on this tooth (valid ${[...valid].join("")})`);
      if (new Set(f.surfaces ?? []).size !== (f.surfaces ?? []).length) out.push(`${fdi}: repeated surface`);
      if (f.condition === "SEALANT" && (info.type === "INCISOR" || info.type === "CANINE")) out.push(`${fdi}: sealant is charted on posterior teeth`);
    } else if (f.surfaces?.length) out.push(`${fdi}: ${f.condition} is a whole-tooth condition, no surfaces`);
    if (NEEDS_MATERIAL.has(f.condition) && !f.material) out.push(`${fdi}: ${f.condition} needs a material`);
    if (f.note && f.note.length > 500) out.push(`${fdi}: note longer than 500 characters`);
  }
  const absent = conds.filter((c) => ABSENT.has(c));
  if (absent.length > 1) out.push(`${fdi}: ${absent.join(" and ")} are exclusive`);
  if (conds.includes("MISSING") && conds.some((c) => c !== "MISSING" && c !== "PONTIC")) out.push(`${fdi}: a missing tooth can only carry a pontic`);
  if (conds.includes("PONTIC") && !conds.includes("MISSING")) out.push(`${fdi}: a pontic replaces a missing tooth (chart MISSING too)`);
  if (conds.includes("IMPLANT") && conds.some((c) => c !== "IMPLANT" && c !== "CROWN")) out.push(`${fdi}: an implant site only carries an implant crown`);
  if ((conds.includes("UNERUPTED") || conds.includes("IMPACTED")) && conds.length > 1) out.push(`${fdi}: an unerupted or impacted tooth carries no other finding`);
  return out;
}

/** Whole-chart rules: in MIXED dentition a primary tooth and its erupted successor cannot both be present (one must be MISSING/UNERUPTED). */
export function validateOdontogram(dentition: Dentition, findings: Readonly<Record<string, readonly ToothFinding[]>>): string[] {
  const out: string[] = [];
  for (const [site, fs] of Object.entries(findings)) out.push(...validateToothFindings(Number(site), dentition, fs));
  if (dentition === "MIXED") for (const site of Object.keys(findings)) {
    const fdi = Number(site); let primary = false; try { primary = toothInfo(fdi).primary; } catch { continue; }
    if (!primary) continue;
    const succ = findings[String(successorOf(fdi))] ?? []; const prim = findings[site] ?? [];
    const present = (fs: readonly ToothFinding[]) => fs.length > 0 && !fs.some((f) => ABSENT.has(f.condition) || f.condition === "PONTIC");
    if (present(prim) && present(succ)) out.push(`${fdi} and successor ${successorOf(fdi)} are both charted as present; chart one as MISSING or UNERUPTED`);
  }
  return out;
}

export interface DentalExam { snapshot: OdontogramSnapshot; dentition: Dentition }

export function startExam(i: { examId: string; patientRef: string; dentition: Dentition; dentistId: string; at: string; previous?: DentalExam }): DentalExam {
  if (i.previous && i.previous.snapshot.status !== "SIGNED") throw new DomainError("BASE_NOT_SIGNED", "start from a signed examination");
  const snap = newDraft<ToothFinding>({ chartId: i.previous?.snapshot.chartId ?? i.examId, kind: "odontogram", subjectRef: i.patientRef, recordedBy: i.dentistId, takenAt: i.at, ...(i.previous ? { from: i.previous.snapshot } : {}) });
  if (i.previous && i.previous.dentition !== i.dentition) {
    // Dentition changed (for example PRIMARY to MIXED): keep only findings valid in the new dentition.
    const kept = Object.fromEntries(Object.entries(snap.findings).filter(([s]) => belongsTo(Number(s), i.dentition)));
    return { dentition: i.dentition, snapshot: { ...snap, findings: kept } };
  }
  return { dentition: i.dentition, snapshot: snap };
}

export function chartTooth(e: DentalExam, fdi: number, findings: ToothFinding[]): DentalExam {
  const issues = validateToothFindings(fdi, e.dentition, findings);
  if (issues.length) throw new DomainError("CHART_INVALID", issues.join("; "));
  return { ...e, snapshot: setSite(e.snapshot, String(fdi), findings) };
}

/** Signing needs the dentist's credentialed sign-off; the whole chart is re-validated first. */
export function signExam(e: DentalExam, dentistId: string, at: string): DentalExam {
  const issues = validateOdontogram(e.dentition, e.snapshot.findings);
  if (issues.length) throw new DomainError("CHART_INVALID", issues.join("; "));
  return { ...e, snapshot: signSnapshot(e.snapshot, dentistId, at) };
}
export function amendExam(e: DentalExam, reason: string, dentistId: string, at: string): DentalExam { return { ...e, snapshot: amendSnapshot(e.snapshot, reason, dentistId, at) }; }

export function toothState(e: DentalExam, fdi: number): readonly ToothFinding[] { return e.snapshot.findings[String(fdi)] ?? []; }
export function isToothAbsent(e: DentalExam | undefined, fdi: number): boolean { return !!e && toothState(e, fdi).some((f) => ABSENT.has(f.condition)); }

export interface ExamComparison { fromVersion: number; toVersion: number; changedTeeth: number[]; newlyMissing: number[]; newCariesSurfaces: number; resolvedCariesSurfaces: number }
/** Compares two signed examinations of the same chart: which teeth changed, new missing teeth, caries surfaces gained and lost. */
export function compareExams(a: DentalExam, b: DentalExam): ExamComparison {
  const d = diffSnapshots(a.snapshot, b.snapshot);
  const cariesSurf = (fs: readonly ToothFinding[]) => fs.filter((f) => f.condition === "CARIES").reduce((n, f) => n + (f.surfaces?.length ?? 0), 0);
  return {
    fromVersion: d.fromVersion, toVersion: d.toVersion,
    changedTeeth: d.changed.map((c) => Number(c.site)),
    newlyMissing: d.changed.filter((c) => c.added.some((f) => f.condition === "MISSING")).map((c) => Number(c.site)),
    newCariesSurfaces: d.changed.reduce((n, c) => n + cariesSurf(c.added), 0),
    resolvedCariesSurfaces: d.changed.reduce((n, c) => n + cariesSurf(c.removed), 0),
  };
}

/**
 * Maps a Clinic CL-07 `DentalChartTooth.status` string for read-only import of a legacy chart (no write-back). Legacy rows have no
 * surfaces, so CARIES/FILLED and unknown values are never turned into a guessed finding: they come back as needsRecharting.
 */
export function fromLegacyClinicStatus(status: string): { findings: ToothFinding[]; needsRecharting: boolean } {
  const s = status.trim().toUpperCase();
  const map: Record<string, ToothFinding[]> = {
    HEALTHY: [], SOUND: [], MISSING: [{ condition: "MISSING" }], EXTRACTED: [{ condition: "MISSING" }], IMPLANT: [{ condition: "IMPLANT" }],
    RCT: [{ condition: "ROOT_CANAL_TREATED" }], ROOT_CANAL: [{ condition: "ROOT_CANAL_TREATED" }], CROWN: [{ condition: "CROWN", material: "OTHER" }],
  };
  const f = map[s];
  return f ? { findings: f, needsRecharting: false } : { findings: [], needsRecharting: true };
}
