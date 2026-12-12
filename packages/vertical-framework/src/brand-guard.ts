import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Kiorly brand guard for the staff web apps (founder, 4 Dec 2026: Radiology and Dental must follow the Kiorly look and use the official marks only).
 * The official files live ONCE, in the KVF web/brand folder (the Kiorly Unified Brand Identity V1.0 logos from _brand/kiorly-brand, generated per product accent from the founder SVGs, each listed with its sha256 in BRAND-CHECKSUMS.json). A product's CI calls `checkBrand` on its own web folder:
 *  - every brand file still matches its recorded checksum (an edited or redrawn mark fails);
 *  - the pages use only brand/ files for logos and favicons (no other svg/png logo file, no inline drawn mark, no logo.svg);
 *  - the product's own logo (kiorly-<product>-logo.svg and -logo-dark.svg) is used in the sign-in screen and the app header, and the favicon is the product's.
 * Returns the problems; empty = compliant.
 */
export interface BrandCheck { brandDir: string; webDir: string; product: "radiology" | "dental"; pages?: string[] }

const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");

export function checkBrand(c: BrandCheck): string[] {
  const out: string[] = [];
  const manifestPath = join(c.brandDir, "BRAND-CHECKSUMS.json");
  if (!existsSync(manifestPath)) return [`${manifestPath} is missing`];
  const want = (JSON.parse(readFileSync(manifestPath, "utf8")) as { files: Record<string, string> }).files;
  const have = walk(c.brandDir).map((f) => relative(c.brandDir, f).split("\\").join("/")).filter((f) => f !== "BRAND-CHECKSUMS.json");
  for (const f of have) if (!want[f]) out.push(`brand/${f} is not an official brand file (not in BRAND-CHECKSUMS.json)`);
  for (const [f, h] of Object.entries(want)) { const p = join(c.brandDir, f); if (!existsSync(p)) out.push(`brand/${f} is missing`); else if (sha(p) !== h) out.push(`brand/${f} differs from the official file`); }
  // no logo artwork outside brand/: any other svg, png or ico at the top of the web folder is a home-made mark
  for (const f of readdirSync(c.webDir)) if (/\.(svg|png|ico)$/i.test(f)) out.push(`${f}: logos and icons come from brand/ only`);
  const pages = c.pages ?? readdirSync(c.webDir).filter((f) => f.endsWith(".html"));
  for (const page of pages) {
    const html = readFileSync(join(c.webDir, page), "utf8");
    for (const m of html.matchAll(/<link[^>]+rel="(?:icon|apple-touch-icon)"[^>]*>/g)) if (!m[0].includes(`href="brand/${c.product}/`)) out.push(`${page}: favicon must be brand/${c.product}/...`);
    for (const m of html.matchAll(/<img[^>]+src="([^"]+)"/g)) if (/logo|mark|lockup/i.test(m[1]!) && !m[1]!.startsWith("brand/")) out.push(`${page}: ${m[1]} is not an official brand file`);
    if (/#362fa2/i.test(html)) out.push(`${page}: #362FA2 is a retired colour (Kiorly indigo is #3730A3)`); // brand-allow: legacy-record (this guard exists to catch the retired colour)
    // a hand-drawn Kiorly/Kiorly mark: the chevron polylines or the pulse path of the official geometry, pasted inline
    if (/points="373,237|points="720,237|M222 440 H510/.test(html)) out.push(`${page}: the mark is drawn inline; use brand/ files`);
  }
  const index = join(c.webDir, "index.html");
  if (existsSync(index)) {
    const html = readFileSync(index, "utf8");
    for (const v of [`brand/kiorly-${c.product}-logo.svg`, `brand/kiorly-${c.product}-logo-dark.svg`]) if (!html.includes(v)) out.push(`index.html: ${v} is not used (sign-in and header show the product lockup)`);
  }
  return out;
}
