import { DomainError } from "@kiorly/vertical-framework";

/**
 * Tooth identity. FDI (ISO 3950) two-digit notation is canonical inside the engine and in storage; Universal and Palmer are
 * display and input formats only. Quadrants: permanent 1 upper right, 2 upper left, 3 lower left, 4 lower right; primary 5 to 8.
 */
export type Numbering = "FDI" | "UNIVERSAL" | "PALMER";
export type Dentition = "PERMANENT" | "PRIMARY" | "MIXED";
export type ToothType = "INCISOR" | "CANINE" | "PREMOLAR" | "MOLAR";
export type Arch = "UPPER" | "LOWER";
export type Side = "RIGHT" | "LEFT";
/** M mesial, D distal, B buccal or labial, L lingual (lower), P palatal (upper), O occlusal (posterior), I incisal (anterior). */
export type Surface = "M" | "D" | "B" | "L" | "P" | "O" | "I";
export const SURFACES: readonly Surface[] = ["M", "D", "B", "L", "P", "O", "I"];

export interface ToothInfo { fdi: number; primary: boolean; quadrant: number; position: number; arch: Arch; side: Side; type: ToothType }

export function toothInfo(fdi: number): ToothInfo {
  if (!Number.isInteger(fdi)) throw new DomainError("TOOTH_INVALID", `not a tooth: ${fdi}`);
  const q = Math.floor(fdi / 10); const p = fdi % 10;
  const primary = q >= 5 && q <= 8;
  if (q < 1 || q > 8 || p < 1 || p > (primary ? 5 : 8)) throw new DomainError("TOOTH_INVALID", `not an FDI tooth number: ${fdi}`);
  const qq = primary ? q - 4 : q;
  const type: ToothType = p <= 2 ? "INCISOR" : p === 3 ? "CANINE" : primary ? "MOLAR" : p <= 5 ? "PREMOLAR" : "MOLAR";
  return { fdi, primary, quadrant: q, position: p, arch: qq <= 2 ? "UPPER" : "LOWER", side: qq === 1 || qq === 4 ? "RIGHT" : "LEFT", type };
}
export function isTooth(fdi: number): boolean { try { toothInfo(fdi); return true; } catch { return false; } }

const PERMANENT = [1, 2, 3, 4].flatMap((q) => [1, 2, 3, 4, 5, 6, 7, 8].map((p) => q * 10 + p));
const PRIMARY = [5, 6, 7, 8].flatMap((q) => [1, 2, 3, 4, 5].map((p) => q * 10 + p));
export function dentitionTeeth(d: Dentition): number[] { return d === "PERMANENT" ? [...PERMANENT] : d === "PRIMARY" ? [...PRIMARY] : [...PERMANENT, ...PRIMARY]; }
export function belongsTo(fdi: number, d: Dentition): boolean { const t = toothInfo(fdi); return d === "MIXED" || (d === "PRIMARY") === t.primary; }
/** The permanent successor of a primary tooth (55 -> 15). Primary molars are succeeded by premolars. */
export function successorOf(primaryFdi: number): number { const t = toothInfo(primaryFdi); if (!t.primary) throw new DomainError("NOT_PRIMARY", `${primaryFdi} is permanent`); return (t.quadrant - 4) * 10 + t.position; }

/** Surfaces that exist on a tooth: O on posterior, I on anterior; P on upper, L on lower; M, D and B on all. */
export function validSurfaces(fdi: number): Surface[] {
  const t = toothInfo(fdi); const anterior = t.type === "INCISOR" || t.type === "CANINE";
  return ["M", "D", "B", t.arch === "UPPER" ? "P" : "L", anterior ? "I" : "O"];
}
/** Teeth where furcation is charted: molars and upper first premolars (permanent), primary molars. */
export function hasFurcation(fdi: number): boolean { const t = toothInfo(fdi); return t.type === "MOLAR" || (!t.primary && t.arch === "UPPER" && t.position === 4); }

// ---- Universal (ADA) ----
const LETTERS = "ABCDEFGHIJKLMNOPQRST";
export function fdiToUniversal(fdi: number): string {
  const t = toothInfo(fdi); const p = t.position;
  if (!t.primary) return String([0, 9 - p, 8 + p, 25 - p, 24 + p][t.quadrant] as number);
  return LETTERS[[0, 0, 0, 0, 0, 5 - p, 4 + p, 15 - p, 14 + p][t.quadrant] as number] as string;
}
export function universalToFdi(u: string): number {
  const s = u.trim().toUpperCase();
  if (/^\d{1,2}$/.test(s)) {
    const n = Number(s); if (n < 1 || n > 32) throw new DomainError("TOOTH_INVALID", `Universal number out of range: ${u}`);
    if (n <= 8) return 10 + (9 - n); if (n <= 16) return 20 + (n - 8); if (n <= 24) return 30 + (25 - n); return 40 + (n - 24);
  }
  const i = LETTERS.indexOf(s); if (s.length !== 1 || i < 0) throw new DomainError("TOOTH_INVALID", `not a Universal tooth: ${u}`);
  if (i <= 4) return 50 + (5 - i); if (i <= 9) return 60 + (i - 4); if (i <= 14) return 70 + (15 - i); return 80 + (i - 14);
}

// ---- Palmer (Zsigmondy-Palmer): quadrant plus 1 to 8 or A to E. Text form "UR6", "LLB"; display form uses the quadrant brackets. ----
const QUAD = ["", "UR", "UL", "LL", "LR"] as const;
export function fdiToPalmer(fdi: number): string { const t = toothInfo(fdi); return `${QUAD[t.primary ? t.quadrant - 4 : t.quadrant]}${t.primary ? "ABCDE"[t.position - 1] : t.position}`; }
export function palmerToFdi(s: string): number {
  const m = /^(UR|UL|LL|LR)([1-8]|[A-E])$/.exec(s.trim().toUpperCase()); if (!m) throw new DomainError("TOOTH_INVALID", `not a Palmer tooth: ${s}`);
  const q = QUAD.indexOf(m[1] as (typeof QUAD)[number]); const c = m[2] as string;
  return /\d/.test(c) ? q * 10 + Number(c) : (q + 4) * 10 + ("ABCDE".indexOf(c) + 1);
}
/** Palmer with the quadrant grid symbol: UR 6⏌, UL ⎿6, LR 6⏋, LL ⎾6. */
export function palmerDisplay(fdi: number): string {
  const t = toothInfo(fdi); const q = t.primary ? t.quadrant - 4 : t.quadrant; const c = t.primary ? "ABCDE"[t.position - 1] : String(t.position);
  return q === 1 ? `${c}⏌` : q === 2 ? `⎿${c}` : q === 4 ? `${c}⏋` : `⎾${c}`;
}

export function formatTooth(fdi: number, n: Numbering): string { return n === "FDI" ? String(toothInfo(fdi).fdi) : n === "UNIVERSAL" ? fdiToUniversal(fdi) : fdiToPalmer(fdi); }
export function parseTooth(s: string, n: Numbering): number {
  if (n === "FDI") { const v = Number(s.trim()); if (!/^\d{2}$/.test(s.trim()) || !isTooth(v)) throw new DomainError("TOOTH_INVALID", `not an FDI tooth: ${s}`); return v; }
  return n === "UNIVERSAL" ? universalToFdi(s) : palmerToFdi(s);
}

/** Position along the arch from the patient's right to left (distal right molar = 0); used for contiguity (bridges). */
export function archIndex(fdi: number): number {
  const t = toothInfo(fdi); const max = t.primary ? 5 : 8; const q = t.primary ? t.quadrant - 4 : t.quadrant;
  return q === 1 || q === 4 ? max - t.position : max + t.position - 1;
}
