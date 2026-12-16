/**
 * KIORLY_I18N_FR_ES W1-ENG-1: Windows-1252 (WinAnsi) text for the Latin-only sealed-report PDF writer.
 *
 * The writer declares `/WinAnsiEncoding` on built-in Helvetica, which draws every glyph French and Spanish need
 * (é è ê à ç œ ù ñ ¿ ¡ « » ’ € ...). Text is written as latin1 "byte characters", so a code point above U+00FF must first be
 * mapped to its WinAnsi byte (’ -> 0x92, œ -> 0x9C, € -> 0x80); a code point with no WinAnsi byte (Arabic, CJK, emoji) has no glyph here and
 * the caller must refuse it (PDF_FONT_REQUIRED, font path RM_PDF_FONT_PATH) instead of drawing a wrong glyph or "?".
 */

/** Unicode code point -> byte, for the 0x80-0x9F block of Windows-1252. */
export const WIN_ANSI_EXTRA: Readonly<Record<number, number>> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88,
  0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93,
  0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b,
  0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

const SPACE_LIKE = new Set([0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x202f, 0x205f, 0x3000]);

/** Invisible format controls (bidi marks and isolates, joiners, zero-width space, BOM): never drawn. */
export function isInvisibleFormatControl(cp: number): boolean {
  return (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2060 && cp <= 0x2064) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0xfeff || cp === 0x061c;
}

/**
 * `s` as a string of WinAnsi byte characters (each char code is the byte), or `null` when some character has no WinAnsi glyph.
 * U+0000-U+00FF pass through unchanged (so ASCII and Latin-1 output is identical to before), except the C1 block U+0080-U+009F,
 * which are not characters and would otherwise be drawn as unrelated WinAnsi glyphs.
 */
export function toWinAnsiBytes(s: string): string | null {
  let out = "";
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0x7f || (cp >= 0xa0 && cp <= 0xff)) out += ch;
    else if (WIN_ANSI_EXTRA[cp] != null) out += String.fromCharCode(WIN_ANSI_EXTRA[cp]!);
    else if (SPACE_LIKE.has(cp)) out += " ";
    else if (cp === 0x2011 || cp === 0x2212) out += "-";
    else if (isInvisibleFormatControl(cp)) continue;
    else return null;
  }
  return out;
}
