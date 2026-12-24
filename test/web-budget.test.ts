import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// Initial-load budget for the staff web (W284, W234-F06 / F14). The entry page, every script it loads (static imports followed; dynamic import() is lazy and not counted)
// and every stylesheet, measured as gzip level 6 (what the nginx image sends). The ceiling lives in apps/web/public/web-budget.json next to the measured baseline:
// a change that grows the initial load past it fails here; lowering the ceiling after a real reduction is the ratchet. No browser, no network, no new CI job.
const ROOT = fileURLToPath(new URL("../apps/web/public/", import.meta.url));
const budget = JSON.parse(readFileSync(join(ROOT, "../web-budget.json"), "utf8")) as { entry: string; baseline: Record<string, number>; ceiling: Record<string, number> };

export function measure(entry: string) {
  const html = readFileSync(join(ROOT, entry), "utf8");
  const scripts = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]!);
  const css = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1]!);
  const seen = new Set<string>(); const lazy = new Set<string>(); const q = [...scripts];
  while (q.length) {
    const f = q.pop()!; if (seen.has(f) || /^https?:/.test(f) || !existsSync(join(ROOT, f))) continue; seen.add(f);
    const src = readFileSync(join(ROOT, f), "utf8");
    for (const m of src.matchAll(/(?:^|[\n;])\s*(?:import|export)\s[^"'`;]*?from\s*["'](\.[^"']+)["']|(?:^|[\n;])\s*import\s*["'](\.[^"']+)["']/g)) { const r = normalize(join(dirname(f), (m[1] ?? m[2])!)); if (!seen.has(r)) q.push(r); }
    for (const m of src.matchAll(/import\(\s*["'](\.[^"']+)["']\s*\)/g)) lazy.add(normalize(join(dirname(f), m[1]!)));
  }
  const size = (fs: string[]) => fs.reduce((a, f) => { const p = join(ROOT, f); if (!existsSync(p)) return a; const b = readFileSync(p); return { raw: a.raw + b.length, gz: a.gz + gzipSync(b, { level: 6 }).length, files: a.files + 1 }; }, { raw: 0, gz: 0, files: 0 });
  const initial = [...seen].filter((f) => !lazy.has(f) || scripts.includes(f));
  return { scripts: size(initial), css: size(css) };
}

test("the initial load stays within the committed budget", () => {
  const m = measure(budget.entry);
  assert.ok(m.scripts.files >= 3 && m.css.files >= 3, "the measurement really found the page's scripts and stylesheets (not an empty set)");
  assert.ok(m.scripts.gz <= budget.ceiling.scriptsGzip!, `scripts ${m.scripts.gz} B gzip > ceiling ${budget.ceiling.scriptsGzip}`);
  assert.ok(m.css.gz <= budget.ceiling.cssGzip!, `css ${m.css.gz} B gzip > ceiling ${budget.ceiling.cssGzip}`);
  assert.ok(m.scripts.files <= budget.ceiling.scriptFiles!, `script files ${m.scripts.files} > ceiling ${budget.ceiling.scriptFiles}`);
});

test("the ceiling is a ratchet: within 10 percent of the recorded baseline, so it cannot drift upward unnoticed", () => {
  for (const k of ["scriptsGzip", "cssGzip", "scriptFiles"] as const) assert.ok(budget.ceiling[k]! <= Math.ceil(budget.baseline[k]! * 1.1), `${k}: ceiling above baseline + 10%`);
});
