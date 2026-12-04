import { randomUUID } from "node:crypto";

/**
 * Minimal DICOM Part 10 encoder and decoder (Explicit VR Little Endian) for the few objects Kiorly produces itself:
 * synthetic test images, report attach-back objects (Basic Text SR, Encapsulated PDF) and modality worklist items.
 * It is NOT a DICOM toolkit: no compression, no big endian, no implicit VR on write, no private tags beyond UN passthrough.
 * Medical images from modalities are never re-encoded here; they are stored byte-for-byte.
 */
export const TS_EXPLICIT_LE = "1.2.840.10008.1.2.1";
export const SOP = {
  CT: "1.2.840.10008.5.1.4.1.1.2",
  BASIC_TEXT_SR: "1.2.840.10008.5.1.4.1.1.88.11",
  XRAY_DOSE_SR: "1.2.840.10008.5.1.4.1.1.88.67",
  ENHANCED_SR: "1.2.840.10008.5.1.4.1.1.88.22",
  ENCAPSULATED_PDF: "1.2.840.10008.5.1.4.1.1.104.1",
  MWL_FIND: "1.2.840.10008.5.1.4.31",
} as const;
const IMPLEMENTATION_CLASS_UID = "2.25.158240417603871554640259253917883301577";

export type Vr = "AE" | "CS" | "DA" | "DS" | "IS" | "LO" | "LT" | "OB" | "OW" | "PN" | "SH" | "SQ" | "TM" | "UI" | "UL" | "US" | "UT" | "ST" | "AS";
export type Tag = number; // (group << 16) | element
export const tag = (g: number, e: number): Tag => ((g << 16) | e) >>> 0;
export type Value = string | number | Uint8Array | Dataset[];
export interface Element { tag: Tag; vr: Vr; value: Value }
export type Dataset = Element[];

const LONG_VR = new Set<Vr>(["OB", "OW", "SQ", "UT"]);
const TEXT_PAD_NUL = new Set<Vr>(["UI"]);

const encText = (s: string, vr: Vr): Buffer => {
  let b = Buffer.from(s, "utf8");
  if (b.length % 2) b = Buffer.concat([b, Buffer.from([TEXT_PAD_NUL.has(vr) ? 0 : 0x20])]);
  return b;
};

function encodeValue(e: Element): Buffer {
  const v = e.value;
  switch (e.vr) {
    case "US": { const b = Buffer.alloc(2); b.writeUInt16LE(Number(v)); return b; }
    case "UL": { const b = Buffer.alloc(4); b.writeUInt32LE(Number(v)); return b; }
    case "OB": case "OW": { const u = v as Uint8Array; const b = Buffer.from(u); return b.length % 2 ? Buffer.concat([b, Buffer.from([0])]) : b; }
    case "SQ": return Buffer.concat((v as Dataset[]).map((item) => { const body = encodeDataset(item); const h = Buffer.alloc(8); h.writeUInt16LE(0xfffe, 0); h.writeUInt16LE(0xe000, 2); h.writeUInt32LE(body.length, 4); return Buffer.concat([h, body]); }));
    default: return encText(String(v), e.vr);
  }
}

export function encodeDataset(ds: Dataset): Buffer {
  const parts: Buffer[] = [];
  for (const e of [...ds].sort((a, b) => a.tag - b.tag)) {
    const body = encodeValue(e);
    const long = LONG_VR.has(e.vr);
    const h = Buffer.alloc(long ? 12 : 8);
    h.writeUInt16LE(e.tag >>> 16, 0); h.writeUInt16LE(e.tag & 0xffff, 2); h.write(e.vr, 4, "latin1");
    if (long) h.writeUInt32LE(body.length, 8); else h.writeUInt16LE(body.length, 6);
    parts.push(h, body);
  }
  return Buffer.concat(parts);
}

/** Part 10 file: 128-byte preamble, "DICM", file meta group (0002) in Explicit VR LE, then the dataset. */
export function encodePart10(ds: Dataset, sopClassUid: string, sopInstanceUid: string): Buffer {
  const meta = encodeDataset([
    { tag: tag(0x2, 0x1), vr: "OB", value: Uint8Array.from([0, 1]) },
    { tag: tag(0x2, 0x2), vr: "UI", value: sopClassUid },
    { tag: tag(0x2, 0x3), vr: "UI", value: sopInstanceUid },
    { tag: tag(0x2, 0x10), vr: "UI", value: TS_EXPLICIT_LE },
    { tag: tag(0x2, 0x12), vr: "UI", value: IMPLEMENTATION_CLASS_UID },
    { tag: tag(0x2, 0x13), vr: "SH", value: "KIORLY_RM" },
  ]);
  const group = encodeDataset([{ tag: tag(0x2, 0x0), vr: "UL", value: meta.length }]);
  return Buffer.concat([Buffer.alloc(128), Buffer.from("DICM"), group, meta, encodeDataset(ds)]);
}

export interface DecodedElement { tag: Tag; vr: string; value: string | number | Buffer | DecodedDataset[] }
export type DecodedDataset = Map<Tag, DecodedElement>;

/** Decoder for Part 10 files written by `encodePart10` or any Explicit VR Little Endian file. Throws on anything else. */
export function decodePart10(buf: Uint8Array): { meta: DecodedDataset; data: DecodedDataset } {
  const b = Buffer.from(buf);
  if (b.length < 136 || b.subarray(128, 132).toString("latin1") !== "DICM") throw new Error("not a DICOM Part 10 file");
  const pos = 132; const meta: DecodedDataset = new Map(); const data: DecodedDataset = new Map();
  const gl = b.readUInt32LE(pos + 8); const metaEnd = pos + 12 + gl;
  readExplicitLe(b, pos, metaEnd, meta);
  readExplicitLe(b, metaEnd, b.length, data);
  return { meta, data };
}
/** A bare Explicit VR Little Endian dataset (no preamble or file meta), as carried in a DIMSE message. */
export function decodeDataset(buf: Uint8Array): DecodedDataset { const b = Buffer.from(buf); const d: DecodedDataset = new Map(); readExplicitLe(b, 0, b.length, d); return d; }
function readExplicitLe(b: Buffer, start0: number, end0: number, into0: DecodedDataset): number {
  const ITEM = tag(0xfffe, 0xe000), ITEM_END = tag(0xfffe, 0xe00d), SEQ_END = tag(0xfffe, 0xe0dd), UNDEFINED = 0xffffffff;
  /** Reads elements into `into` until `end`, or until an item delimitation item (undefined-length items, R03 dose reports from real modalities). */
  const readSet = (start: number, end: number, into: DecodedDataset): number => {
    let p = start;
    while (p < end) {
      const t = tag(b.readUInt16LE(p), b.readUInt16LE(p + 2));
      if (t === ITEM_END) return p + 8;
      const vr = b.toString("latin1", p + 4, p + 6);
      let len: number; let off: number;
      if (LONG_VR.has(vr as Vr) || vr === "UN" || vr === "OF" || vr === "UC" || vr === "UR") { len = b.readUInt32LE(p + 8); off = p + 12; } else { len = b.readUInt16LE(p + 6); off = p + 8; }
      if (vr === "SQ") {
        const items: DecodedDataset[] = []; let q = off; const stop = len === UNDEFINED ? end : off + len;
        while (q < stop) {
          const it = tag(b.readUInt16LE(q), b.readUInt16LE(q + 2));
          if (it === SEQ_END) { q += 8; break; }
          if (it !== ITEM) throw new Error("malformed sequence");
          const ilen = b.readUInt32LE(q + 4); const item: DecodedDataset = new Map();
          q = ilen === UNDEFINED ? readSet(q + 8, stop, item) : (readSet(q + 8, q + 8 + ilen, item), q + 8 + ilen);
          items.push(item);
        }
        into.set(t, { tag: t, vr, value: items });
        p = len === UNDEFINED ? q : off + len; continue;
      }
      if (len === UNDEFINED) throw new Error("undefined length is supported for sequences only");
      const raw = b.subarray(off, off + len);
      let value: DecodedElement["value"];
      if (vr === "US") value = raw.readUInt16LE(0);
      else if (vr === "UL") value = raw.readUInt32LE(0);
      else if (vr === "OB" || vr === "OW" || vr === "UN") value = Buffer.from(raw);
      else value = raw.toString("utf8").replace(/[\0 ]+$/, "");
      into.set(t, { tag: t, vr, value });
      p = off + len;
    }
    return p;
  };
  return readSet(start0, end0, into0);
}
export const str = (d: DecodedDataset, t: Tag): string | undefined => { const v = d.get(t)?.value; return typeof v === "string" ? v : undefined; };

/** `2.25.<uuid as a decimal integer>`: globally unique without a registered root (DICOM PS3.5 B.2). */
export function newUid(): string { return "2.25." + BigInt("0x" + randomUUID().replace(/-/g, "")).toString(); }
export const isDicomUid = (s: string): boolean => s.length <= 64 && /^(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*))+$/.test(s);

const ASCII = /^[\x20-\x7e]*$/;
const dicomDate = (iso: string) => iso.slice(0, 10).replace(/-/g, "");
const dicomTime = (iso: string) => iso.slice(11, 19).replace(/:/g, "");
/** Patient name in DICOM PN form from a "Given Family" string (best effort; synthetic data and display only). */
const pn = (name: string) => name;

export interface StudyIdentity { studyInstanceUid: string; accessionNumber: string; patientId: string; patientName: string; patientBirthDate?: string; patientSex?: string; studyDateTime: string }

const patientStudyElements = (s: StudyIdentity): Element[] => [
  { tag: tag(0x8, 0x5), vr: "CS", value: "ISO_IR 192" },
  { tag: tag(0x8, 0x20), vr: "DA", value: dicomDate(s.studyDateTime) },
  { tag: tag(0x8, 0x30), vr: "TM", value: dicomTime(s.studyDateTime) },
  { tag: tag(0x8, 0x50), vr: "SH", value: s.accessionNumber },
  { tag: tag(0x10, 0x10), vr: "PN", value: pn(s.patientName) },
  { tag: tag(0x10, 0x20), vr: "LO", value: s.patientId },
  { tag: tag(0x10, 0x30), vr: "DA", value: s.patientBirthDate ?? "" },
  { tag: tag(0x10, 0x40), vr: "CS", value: s.patientSex ?? "" },
  { tag: tag(0x20, 0xd), vr: "UI", value: s.studyInstanceUid },
  { tag: tag(0x20, 0x10), vr: "SH", value: s.accessionNumber },
];

/** A tiny synthetic CT slice (16x16, 16-bit). Test data only: it contains no real patient and no real anatomy. */
export function buildSyntheticCt(s: StudyIdentity, o: { seriesInstanceUid?: string; sopInstanceUid?: string; instanceNumber?: number } = {}): { bytes: Buffer; sopInstanceUid: string; seriesInstanceUid: string } {
  const sop = o.sopInstanceUid ?? newUid(); const series = o.seriesInstanceUid ?? newUid();
  const px = Buffer.alloc(16 * 16 * 2); for (let i = 0; i < 256; i++) px.writeUInt16LE((i * 37) % 4096, i * 2);
  const ds: Dataset = [
    ...patientStudyElements(s),
    { tag: tag(0x8, 0x16), vr: "UI", value: SOP.CT }, { tag: tag(0x8, 0x18), vr: "UI", value: sop }, { tag: tag(0x8, 0x60), vr: "CS", value: "CT" },
    { tag: tag(0x20, 0xe), vr: "UI", value: series }, { tag: tag(0x20, 0x11), vr: "IS", value: "1" }, { tag: tag(0x20, 0x13), vr: "IS", value: String(o.instanceNumber ?? 1) },
    { tag: tag(0x28, 0x2), vr: "US", value: 1 }, { tag: tag(0x28, 0x4), vr: "CS", value: "MONOCHROME2" },
    { tag: tag(0x28, 0x10), vr: "US", value: 16 }, { tag: tag(0x28, 0x11), vr: "US", value: 16 },
    { tag: tag(0x28, 0x100), vr: "US", value: 16 }, { tag: tag(0x28, 0x101), vr: "US", value: 16 }, { tag: tag(0x28, 0x102), vr: "US", value: 15 }, { tag: tag(0x28, 0x103), vr: "US", value: 0 },
    { tag: tag(0x7fe0, 0x10), vr: "OW", value: px },
  ];
  return { bytes: encodePart10(ds, SOP.CT, sop), sopInstanceUid: sop, seriesInstanceUid: series };
}

export interface ReportSrInput { reportId: string; versionNo: number; releasedAt: string; verified: boolean; technique: string; findings: string; impression: string; sealSha256?: string }
const code = (value: string, scheme: string, meaning: string): Dataset => [
  { tag: tag(0x8, 0x100), vr: "SH", value }, { tag: tag(0x8, 0x102), vr: "SH", value: scheme }, { tag: tag(0x8, 0x104), vr: "LO", value: meaning },
];
const textItem = (value: string, scheme: string, meaning: string, text: string): Dataset => [
  { tag: tag(0x40, 0xa010), vr: "CS", value: "CONTAINS" }, { tag: tag(0x40, 0xa040), vr: "CS", value: "TEXT" },
  { tag: tag(0x40, 0xa043), vr: "SQ", value: [code(value, scheme, meaning)] }, { tag: tag(0x40, 0xa160), vr: "UT", value: text },
];

/**
 * Basic Text SR (SOP class 1.2.840.10008.5.1.4.1.1.88.11) carrying a released radiology report, UTF-8 so Arabic is preserved.
 * Attached to the SAME study (same StudyInstanceUID and Accession) in its own series, so viewers show the report next to the images.
 */
export function buildReportSr(study: StudyIdentity, r: ReportSrInput): { bytes: Buffer; sopInstanceUid: string; seriesInstanceUid: string } {
  const sop = newUid(); const series = newUid();
  const items: Dataset[] = [];
  if (r.technique.trim()) items.push(textItem("121149", "DCM", "Technique", r.technique));
  items.push(textItem("121071", "DCM", "Finding", r.findings), textItem("121073", "DCM", "Impression", r.impression));
  if (r.sealSha256) items.push(textItem("113002", "DCM", "Report seal (SHA-256)", r.sealSha256));
  const ds: Dataset = [
    ...patientStudyElements(study),
    { tag: tag(0x8, 0x16), vr: "UI", value: SOP.BASIC_TEXT_SR }, { tag: tag(0x8, 0x18), vr: "UI", value: sop }, { tag: tag(0x8, 0x60), vr: "CS", value: "SR" },
    { tag: tag(0x8, 0x103e), vr: "LO", value: `Radiology report v${r.versionNo}` },
    { tag: tag(0x20, 0xe), vr: "UI", value: series }, { tag: tag(0x20, 0x11), vr: "IS", value: "9000" }, { tag: tag(0x20, 0x13), vr: "IS", value: String(r.versionNo) },
    { tag: tag(0x8, 0x23), vr: "DA", value: dicomDate(r.releasedAt) }, { tag: tag(0x8, 0x33), vr: "TM", value: dicomTime(r.releasedAt) },
    { tag: tag(0x40, 0xa040), vr: "CS", value: "CONTAINER" },
    { tag: tag(0x40, 0xa043), vr: "SQ", value: [code("11528-7", "LN", "Radiology Report")] },
    { tag: tag(0x40, 0xa050), vr: "CS", value: "SEPARATE" },
    { tag: tag(0x40, 0xa491), vr: "CS", value: "COMPLETE" }, { tag: tag(0x40, 0xa493), vr: "CS", value: r.verified ? "VERIFIED" : "UNVERIFIED" },
    { tag: tag(0x40, 0xa730), vr: "SQ", value: items },
  ];
  return { bytes: encodePart10(ds, SOP.BASIC_TEXT_SR, sop), sopInstanceUid: sop, seriesInstanceUid: series };
}

/** Encapsulated PDF (1.2.840.10008.5.1.4.1.1.104.1) wrapping a PDF the caller rendered. The PDF bytes are checked for the %PDF- header only. */
export function buildEncapsulatedPdf(study: StudyIdentity, pdf: Uint8Array, title: string): { bytes: Buffer; sopInstanceUid: string; seriesInstanceUid: string } {
  if (Buffer.from(pdf.subarray(0, 5)).toString("latin1") !== "%PDF-") throw new Error("not a PDF");
  const sop = newUid(); const series = newUid();
  const ds: Dataset = [
    ...patientStudyElements(study),
    { tag: tag(0x8, 0x16), vr: "UI", value: SOP.ENCAPSULATED_PDF }, { tag: tag(0x8, 0x18), vr: "UI", value: sop }, { tag: tag(0x8, 0x60), vr: "CS", value: "DOC" },
    { tag: tag(0x20, 0xe), vr: "UI", value: series }, { tag: tag(0x20, 0x11), vr: "IS", value: "9001" }, { tag: tag(0x20, 0x13), vr: "IS", value: "1" },
    { tag: tag(0x28, 0x301), vr: "CS", value: "NO" }, { tag: tag(0x42, 0x10), vr: "ST", value: title },
    { tag: tag(0x42, 0x12), vr: "LO", value: "application/pdf" }, { tag: tag(0x42, 0x11), vr: "OB", value: pdf },
  ];
  return { bytes: encodePart10(ds, SOP.ENCAPSULATED_PDF, sop), sopInstanceUid: sop, seriesInstanceUid: series };
}

export const isAscii = (s: string) => ASCII.test(s);
