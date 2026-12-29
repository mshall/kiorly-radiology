import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Clinical-orientation and image-viewer contract for the Radiology staff web (W284, W234-F08). See Docs/CLINICAL-ORIENTATION.md.
// Imaging is read in an external DICOM viewer opened in its own tab; this web renders no image of the patient, so there is nothing here to mirror, and nothing may be added
// that mirrors, rotates or re-orders laterality text or an image in a right-to-left language. Same rule as the shared package (`kiorly-ui-components`, data-flip-rtl for glyphs only).
// Not clinical validation.
const PUBLIC = fileURLToPath(new URL("../apps/web/public/", import.meta.url));
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(PUBLIC).filter((f) => /\.(css|js)$/.test(f) && !/\.test\.ts$/.test(f) && !f.includes("/premium/"));
const MIRROR = /scaleX\(\s*-|scale\(\s*-|scale\s*:\s*-|rotate\(\s*180|rotateY|rotate\s*:\s*180|writing-mode\s*:\s*vertical/;
// reviewed exceptions: a collapse chevron and a decorative pulse line, never clinical content
const EXCEPTIONS: Record<string, string> = { '[dir="rtl"] .kx-rail-toggle svg': "sidebar collapse chevron", '[dir="rtl"] .kui-pane-pulse': "decorative heartbeat line on the sign-in pane" };

test("no stylesheet or script mirrors or rotates anything except the reviewed glyph and decoration", () => {
  const offenders: string[] = []; const seen: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    if (f.endsWith(".css")) {
      for (const m of src.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const [, selectors = "", body = ""] = m;
        if (!MIRROR.test(body)) continue;
        for (const sel of selectors.split(",").map((s) => s.replace(/\/\*[\s\S]*?\*\//g, "").trim()).filter(Boolean)) { seen.push(sel); if (!(sel in EXCEPTIONS) && !/\[data-flip-rtl\]$/.test(sel)) offenders.push(`${f}: ${sel}`); }
      }
    } else if (MIRROR.test(src)) offenders.push(`${f}: mirroring or rotation in script`);
  }
  assert.deepEqual(offenders, []);
  for (const sel of Object.keys(EXCEPTIONS)) assert.ok(seen.includes(sel), `exception still present (the list cannot go stale): ${sel}`);
});

test("the guard fires: a rule that mirrors laterality text is an offender", () => {
  const rule = '[dir="rtl"] [data-clinical-orientation] { transform: scaleX(-1); }';
  const [, sel = "", body = ""] = /([^{}]+)\{([^{}]*)\}/.exec(rule) ?? [];
  assert.ok(MIRROR.test(body) && !(sel.trim() in EXCEPTIONS));
});

test("viewer contract: the web draws no image of the patient; the viewer opens in its own tab with no opener", () => {
  for (const f of files.filter((x) => x.endsWith(".js"))) assert.doesNotMatch(readFileSync(f, "utf8"), /createElement\(["'](canvas|img|iframe)["']\)|<canvas\b|<iframe\b/, `${f} draws no image in the page`);
  const html = readFileSync(join(PUBLIC, "index.html"), "utf8");
  assert.doesNotMatch(html, /<canvas\b/);
  assert.deepEqual([...html.matchAll(/<img\b[^>]*src="([^"]+)"/g)].map((m) => m[1]).filter((s) => !/^brand\/.*\.svg$/.test(s!)), [], "the only images are the brand logos");
  const launchers = files.filter((f) => f.endsWith(".js")).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/viewer-launch[\s\S]{0,400}?window\.open\(([^)]*)\)/g)].map((m) => `${f}: ${m[1]}`));
  assert.ok(launchers.length >= 2, "both viewer launchers (worklist and integrations) were found");
  for (const l of launchers) assert.match(l, /"_blank",\s*"noopener,noreferrer"/, l);
});

test("laterality choices are words in the user's language; the stored value is the fixed code", () => {
  const html = readFileSync(join(PUBLIC, "index.html"), "utf8");
  const select = /<select name="saSide">([\s\S]*?)<\/select>/.exec(html)?.[1] ?? "";
  assert.deepEqual([...select.matchAll(/value="([A-Z]*)"/g)].map((m) => m[1]), ["", "LEFT", "RIGHT", "BILATERAL"]);
});
