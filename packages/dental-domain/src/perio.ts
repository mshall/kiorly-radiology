import { DomainError, newDraft, setSite, signSnapshot, diffSnapshots } from "@kiorly/vertical-framework";
import type { ChartSnapshot } from "@kiorly/vertical-framework";
import { hasFurcation, toothInfo } from "./numbering.ts";

/**
 * Six-site periodontal chart. Sites per tooth: DB, B, MB (facial) and DL, L, ML (oral; shown as palatal on upper teeth).
 * recessionMm: gingival margin relative to the cemento-enamel junction, positive = recession (apical), negative = enlargement.
 * Clinical attachment level CAL = probing depth + recession. The engine computes measures and flags thresholds from configuration;
 * it never assigns a periodontitis stage or grade: the dentist decides.
 */
export type PerioSite = "DB" | "B" | "MB" | "DL" | "L" | "ML";
export const PERIO_SITES: readonly PerioSite[] = ["DB", "B", "MB", "DL", "L", "ML"];
export interface SiteMeasure { pdMm: number; recessionMm: number; bop: boolean; plaque?: boolean; suppuration?: boolean }
export interface PerioTooth { sites: Partial<Record<PerioSite, SiteMeasure>>; mobility?: 0 | 1 | 2 | 3; furcation?: 0 | 1 | 2 | 3; implant?: boolean }
export type PerioSnapshot = ChartSnapshot<PerioTooth>;

export function validatePerioTooth(fdi: number, t: PerioTooth): string[] {
  const out: string[] = [];
  try { toothInfo(fdi); } catch { return [`${fdi}: not a tooth`]; }
  for (const [k, m] of Object.entries(t.sites)) {
    if (!(PERIO_SITES as readonly string[]).includes(k)) { out.push(`${fdi}: unknown site ${k}`); continue; }
    if (!m) continue;
    if (!Number.isInteger(m.pdMm) || m.pdMm < 0 || m.pdMm > 15) out.push(`${fdi}${k}: probing depth must be a whole number 0 to 15 mm`);
    if (!Number.isInteger(m.recessionMm) || m.recessionMm < -10 || m.recessionMm > 15) out.push(`${fdi}${k}: recession must be a whole number -10 to 15 mm`);
    if (Number.isInteger(m.pdMm) && Number.isInteger(m.recessionMm) && m.pdMm + m.recessionMm < 0) out.push(`${fdi}${k}: attachment level below zero (check the margin sign)`);
  }
  if (t.mobility !== undefined && ![0, 1, 2, 3].includes(t.mobility)) out.push(`${fdi}: mobility 0 to 3`);
  if (t.furcation !== undefined) {
    if (![0, 1, 2, 3].includes(t.furcation)) out.push(`${fdi}: furcation grade 0 to 3`);
    else if (t.furcation > 0 && !hasFurcation(fdi)) out.push(`${fdi}: furcation is charted on molars and upper first premolars only`);
  }
  return out;
}

export function startPerioChart(i: { chartId: string; patientRef: string; by: string; at: string; previous?: PerioSnapshot }): PerioSnapshot {
  // A new perio exam starts empty (every site is measured again), linked to the same chart for comparison.
  return { ...newDraft<PerioTooth>({ chartId: i.previous?.chartId ?? i.chartId, kind: "perio", subjectRef: i.patientRef, recordedBy: i.by, takenAt: i.at, ...(i.previous ? { from: i.previous } : {}) }), findings: {} };
}
export function recordPerioTooth(s: PerioSnapshot, fdi: number, t: PerioTooth): PerioSnapshot {
  const issues = validatePerioTooth(fdi, t); if (issues.length) throw new DomainError("PERIO_INVALID", issues.join("; "));
  return setSite(s, String(fdi), [t]);
}
export function signPerio(s: PerioSnapshot, by: string, at: string): PerioSnapshot { return signSnapshot(s, by, at); }

export interface PerioThresholds { pocketFlagMm: number; deepPocketMm: number; changeFlagMm: number }
export interface PerioSummary {
  teeth: number; sitesMeasured: number; bopPercent: number; plaquePercent: number | null; meanPdMm: number; meanCalMm: number; maxCalMm: number;
  sitesAtOrAbovePocket: number; sitesAtOrAboveDeep: number; teethWithMobility: number; teethWithFurcation: number; flaggedSites: string[];
}
const r1 = (x: number) => Math.round(x * 10) / 10;

export function summarisePerio(s: PerioSnapshot, th: PerioThresholds): PerioSummary {
  let n = 0, bop = 0, plaqN = 0, plaq = 0, pd = 0, cal = 0, maxCal = 0, pocket = 0, deep = 0, mob = 0, furc = 0, teeth = 0; const flagged: string[] = [];
  for (const [site, [t]] of Object.entries(s.findings)) {
    if (!t) continue; teeth++;
    if ((t.mobility ?? 0) > 0) mob++; if ((t.furcation ?? 0) > 0) furc++;
    for (const k of PERIO_SITES) {
      const m = t.sites[k]; if (!m) continue;
      n++; if (m.bop) bop++; if (m.plaque !== undefined) { plaqN++; if (m.plaque) plaq++; }
      const c = m.pdMm + m.recessionMm; pd += m.pdMm; cal += c; maxCal = Math.max(maxCal, c);
      if (m.pdMm >= th.pocketFlagMm) { pocket++; flagged.push(`${site}${k}`); }
      if (m.pdMm >= th.deepPocketMm) deep++;
    }
  }
  return { teeth, sitesMeasured: n, bopPercent: n ? r1((bop * 100) / n) : 0, plaquePercent: plaqN ? r1((plaq * 100) / plaqN) : null, meanPdMm: n ? r1(pd / n) : 0, meanCalMm: n ? r1(cal / n) : 0, maxCalMm: maxCal, sitesAtOrAbovePocket: pocket, sitesAtOrAboveDeep: deep, teethWithMobility: mob, teethWithFurcation: furc, flaggedSites: flagged };
}

export interface SiteChange { site: string; pdFrom: number; pdTo: number; calFrom: number; calTo: number }
/** Sites whose probing depth or CAL changed by at least the configured threshold between two perio exams (both directions). */
export function comparePerio(a: PerioSnapshot, b: PerioSnapshot, th: PerioThresholds): { worsened: SiteChange[]; improved: SiteChange[]; changedTeeth: number } {
  const worsened: SiteChange[] = []; const improved: SiteChange[] = [];
  for (const [tooth, [tb]] of Object.entries(b.findings)) {
    const ta = a.findings[tooth]?.[0]; if (!ta || !tb) continue;
    for (const k of PERIO_SITES) {
      const ma = ta.sites[k]; const mb = tb.sites[k]; if (!ma || !mb) continue;
      const c: SiteChange = { site: `${tooth}${k}`, pdFrom: ma.pdMm, pdTo: mb.pdMm, calFrom: ma.pdMm + ma.recessionMm, calTo: mb.pdMm + mb.recessionMm };
      const d = Math.max(c.pdTo - c.pdFrom, c.calTo - c.calFrom); const g = Math.min(c.pdTo - c.pdFrom, c.calTo - c.calFrom);
      if (d >= th.changeFlagMm) worsened.push(c); else if (-g >= th.changeFlagMm) improved.push(c);
    }
  }
  return { worsened, improved, changedTeeth: diffSnapshots(a, b).changed.length };
}
