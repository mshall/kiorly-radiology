/**
 * R03 radiation dose structured report (RDSR, DICOM PS3.16 TID 10001 projection X-ray and TID 10011 CT) read at the edge gateway: the dose values the
 * modality reported, in the units it stated, with no estimate of our own. Values are taken from the content tree by their DCM concept codes:
 *   113830 Mean CTDIvol (mGy, the highest over the irradiation events), 113813 CT Dose Length Product Total (mGy.cm; else the sum of event DLPs 113838),
 *   113722 Dose Area Product Total (Gy.m2 -> Gy.cm2; else 113725 Dose (RP) Total is not converted), 113730 Total Fluoro Time (s).
 * A value with units we do not recognise is left out (never guessed). Undefined-length sequences and items are read (real modalities write them).
 */
import { SOP, decodePart10, encodePart10, newUid, str, tag } from "./dicom.ts";
import type { Dataset, DecodedDataset, StudyIdentity } from "./dicom.ts";

const T = { CONTENT: tag(0x0040, 0xa730), CONCEPT: tag(0x0040, 0xa043), CODE_VALUE: tag(0x0008, 0x0100), SCHEME: tag(0x0008, 0x0102), MEANING: tag(0x0008, 0x0104),
  MEASURED: tag(0x0040, 0xa300), NUMERIC: tag(0x0040, 0xa30a), UNITS: tag(0x0040, 0x08ea), VALUE_TYPE: tag(0x0040, 0xa040), REL: tag(0x0040, 0xa010),
  STUDY_UID: tag(0x0020, 0x000d), ACCESSION: tag(0x0008, 0x0050), SOP_CLASS: tag(0x0008, 0x0016), SOP_INSTANCE: tag(0x0008, 0x0018) } as const;
export const DOSE_SR_CLASSES: readonly string[] = [SOP.XRAY_DOSE_SR, SOP.ENHANCED_SR];
export interface DoseValues { ctdiVolMgy?: number; dlpMgyCm?: number; dapGyCm2?: number; fluoroSeconds?: number }
export interface ParsedDoseReport { studyInstanceUid: string; accessionNumber: string; sopInstanceUid: string; values: DoseValues; irradiationEvents: number }

const items = (d: DecodedDataset, t: number): DecodedDataset[] => { const v = d.get(t)?.value; return Array.isArray(v) ? v : []; };
const codeOf = (d: DecodedDataset, t: number) => { const c = items(d, t)[0]; return c ? { value: str(c, T.CODE_VALUE) ?? "", scheme: str(c, T.SCHEME) ?? "" } : null; };
/** A NUM content item: its concept code, its numeric value and its units code. */
function numItems(root: DecodedDataset): { code: string; value: number; units: string }[] {
  const out: { code: string; value: number; units: string }[] = [];
  const walk = (d: DecodedDataset) => {
    for (const it of items(d, T.CONTENT)) {
      if (str(it, T.VALUE_TYPE) === "NUM") {
        const c = codeOf(it, T.CONCEPT); const mv = items(it, T.MEASURED)[0];
        const n = mv ? Number(str(mv, T.NUMERIC)) : NaN; const u = mv ? codeOf(mv, T.UNITS)?.value ?? "" : "";
        if (c && c.scheme === "DCM" && Number.isFinite(n)) out.push({ code: c.value, value: n, units: u });
      }
      walk(it);
    }
  };
  walk(root); return out;
}
const DLP = (v: number, u: string) => (u === "mGy.cm" ? v : u === "Gy.cm" ? v * 1000 : undefined);
const DAP = (v: number, u: string) => (u === "Gy.m2" ? v * 10_000 : u === "Gy.cm2" ? v : u === "dGy.cm2" ? v / 10 : u === "mGy.cm2" ? v / 1000 : undefined);
const MGY = (v: number, u: string) => (u === "mGy" ? v : u === "Gy" ? v * 1000 : undefined);
const SEC = (v: number, u: string) => (u === "s" ? v : u === "min" ? v * 60 : undefined);
const round = (v: number | undefined, d = 4) => (v === undefined ? undefined : Math.round(v * 10 ** d) / 10 ** d);

/** Reads a dose SR Part 10 file. Returns null for an SR that is not a dose report (no dose values). */
export function parseDoseReport(part10: Uint8Array): ParsedDoseReport | null {
  const { data } = decodePart10(part10);
  const nums = numItems(data);
  const pick = (code: string, conv: (v: number, u: string) => number | undefined) => nums.filter((n) => n.code === code).map((n) => conv(n.value, n.units)).filter((v): v is number => v !== undefined);
  const ctdi = pick("113830", MGY), dlpTotal = pick("113813", DLP), dlpEvents = pick("113838", DLP), dap = pick("113722", DAP), fluoro = pick("113730", SEC);
  const values: DoseValues = {
    ...(ctdi.length ? { ctdiVolMgy: round(Math.max(...ctdi)) } : {}),
    ...(dlpTotal.length ? { dlpMgyCm: round(dlpTotal[0]) } : dlpEvents.length ? { dlpMgyCm: round(dlpEvents.reduce((a, b) => a + b, 0)) } : {}),
    ...(dap.length ? { dapGyCm2: round(dap[0], 6) } : {}), ...(fluoro.length ? { fluoroSeconds: round(fluoro[0], 1) } : {}),
  };
  if (!Object.keys(values).length) return null;
  return { studyInstanceUid: str(data, T.STUDY_UID) ?? "", accessionNumber: str(data, T.ACCESSION) ?? "", sopInstanceUid: str(data, T.SOP_INSTANCE) ?? "", values, irradiationEvents: Math.max(ctdi.length, dlpEvents.length) };
}

// ---------------------------------------------------------------- synthetic fixtures (tests and demos only)
const code = (value: string, meaning: string, scheme = "DCM"): Dataset => [{ tag: T.CODE_VALUE, vr: "SH", value }, { tag: T.SCHEME, vr: "SH", value: scheme }, { tag: T.MEANING, vr: "LO", value: meaning }];
const num = (c: string, meaning: string, value: number, units: string): Dataset => [
  { tag: T.REL, vr: "CS", value: "CONTAINS" }, { tag: T.VALUE_TYPE, vr: "CS", value: "NUM" }, { tag: T.CONCEPT, vr: "SQ", value: [code(c, meaning)] },
  { tag: T.MEASURED, vr: "SQ", value: [[{ tag: T.UNITS, vr: "SQ", value: [code(units, units, "UCUM")] }, { tag: T.NUMERIC, vr: "DS", value: String(value) }]] }];
const container = (c: string, meaning: string, children: Dataset[]): Dataset => [
  { tag: T.REL, vr: "CS", value: "CONTAINS" }, { tag: T.VALUE_TYPE, vr: "CS", value: "CONTAINER" }, { tag: T.CONCEPT, vr: "SQ", value: [code(c, meaning)] }, { tag: T.CONTENT, vr: "SQ", value: children }];
/** A synthetic CT RDSR (TID 10011 shape) or projection X-ray / fluoroscopy RDSR (TID 10001 shape) for tests. */
export function buildSyntheticDoseSr(s: StudyIdentity, o: { ct?: { events: { ctdiVolMgy: number; dlpMgyCm: number }[]; totalDlpMgyCm?: number }; fluoro?: { dapGyM2: number; seconds: number } }): { bytes: Buffer; sopInstanceUid: string } {
  const sop = newUid(); const children: Dataset[] = [];
  if (o.ct) {
    if (o.ct.totalDlpMgyCm !== undefined) children.push(container("113811", "CT Accumulated Dose Data", [num("113813", "CT Dose Length Product Total", o.ct.totalDlpMgyCm, "mGy.cm")]));
    for (const e of o.ct.events) children.push(container("113819", "CT Acquisition", [container("113829", "CT Dose", [num("113830", "Mean CTDIvol", e.ctdiVolMgy, "mGy"), num("113838", "DLP", e.dlpMgyCm, "mGy.cm")])]));
  }
  if (o.fluoro) children.push(container("113702", "Accumulated X-Ray Dose Data", [num("113722", "Dose Area Product Total", o.fluoro.dapGyM2, "Gy.m2"), num("113730", "Total Fluoro Time", o.fluoro.seconds, "s")]));
  const ds: Dataset = [
    { tag: T.SOP_CLASS, vr: "UI", value: SOP.XRAY_DOSE_SR }, { tag: T.SOP_INSTANCE, vr: "UI", value: sop }, { tag: tag(0x0008, 0x0060), vr: "CS", value: "SR" },
    { tag: T.ACCESSION, vr: "SH", value: s.accessionNumber }, { tag: tag(0x0010, 0x0020), vr: "LO", value: s.patientId }, { tag: T.STUDY_UID, vr: "UI", value: s.studyInstanceUid },
    { tag: tag(0x0020, 0x000e), vr: "UI", value: newUid() }, { tag: T.VALUE_TYPE, vr: "CS", value: "CONTAINER" }, { tag: T.CONCEPT, vr: "SQ", value: [code("113701", "X-Ray Radiation Dose Report")] },
    { tag: T.CONTENT, vr: "SQ", value: children },
  ];
  return { bytes: encodePart10(ds, SOP.XRAY_DOSE_SR, sop), sopInstanceUid: sop };
}
