#!/usr/bin/env node
// Lightweight separation boundary check for kiorly-dental (DS-2 STEP 2, additive, read-only).
// Scans the repository's source text for three boundary regressions and exits 1 with the list if any is found:
//   1. an import of another product/zone repository (marketplace, provider services, another product's package)
//   2. a relative import that resolves outside this repository
//   3. a hard-coded *.kiorly.com host literal in runtime source (tests/docs are excluded)
// Usage: node scripts/separation-boundary.mjs  ->  "separation-boundary: OK" (exit 0) or violations (exit 1).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const SCAN_DIRS = ['packages', 'apps/api/src', 'apps/api/scripts', 'apps/web/src', 'scripts', 'apps'];
const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage', '.git']);
const IGNORE_FILE = /(\.spec\.|\.test\.|\.md$|\.json$|\.lock$|^vendor\/|\.tgz$)/;

const walk = (d) => { try { return readdirSync(d).flatMap((f) => { if (SKIP.has(f)) return []; const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; }); } catch { return []; } };
const files = [...new Set(SCAN_DIRS.flatMap((d) => walk(join(ROOT, d))))].filter((f) => /\.(ts|tsx|mjs|js)$/.test(f) && !IGNORE_FILE.test(relative(ROOT, f).replaceAll('\\', '/')));

const CROSS_ZONE = /^@kiorly\/(marketplace|provider|dental|lab|pharmacy|account|clinics)[^/]*(\/|$)/;

const HOST_LITERAL = /https?:\/\/[a-z0-9.-]*kiorly\.com/i;

/** Return the boundary violations found in one file's text (exported for the unit test). */
export function scanText(relPath, src) {
  const out = [];
  if (IGNORE_FILE.test(relPath.replaceAll('\\', '/'))) return out;
  const code = String(src).replace(/`(?:\\.[^`\\]|\\\\)*`/gs, '``').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const m of code.matchAll(/(?:from|import)\s+["']([^"']+)["']/g)) {
    const spec = m[1];
    if (spec.startsWith('.')) {
      const target = resolve(dirname(join(ROOT, relPath)), spec);
      if (!target.startsWith(ROOT + '/')) out.push(`${relPath}: relative import escapes the repository: ${spec}`);
    } else if (CROSS_ZONE.test(spec)) out.push(`${relPath}: imports another zone/repository package: ${spec}`);
  }
  for (const m of code.matchAll(new RegExp(HOST_LITERAL.source, 'gi'))) out.push(`${relPath}: hard-coded host literal in runtime source: ${m[0]}`);
  return out;
}

export function scan() { return files.flatMap((f) => scanText(relative(ROOT, f), readFileSync(f, 'utf8'))); }

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const v = scan();
  if (v.length) { console.error('separation-boundary violations:\n' + v.join('\n')); process.exit(1); }
  console.log('separation-boundary: OK');
}
