import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// G01 S09-R044 guard: no shipped source, page or locale text may promise unlimited imaging storage. The only storage commitment text the product
// generates is `storageCommitmentText` (a finite figure). Fails if such a promise is added anywhere outside tests and this guard.
const ROOT = new URL("..", import.meta.url).pathname;
const SKIP = new Set(["node_modules", ".git", "dist", "vendor", "Docs"]);
const PROMISE = /\b(unlimited|unbounded|infinite|endless)\b[^\n]{0,40}\b(imaging|image|study|studies|scan|scans|dicom|pacs|storage|archive)\b|\b(imaging|image|study|studies|scan|scans|dicom|pacs|storage|archive)\b[^\n]{0,40}\b(unlimited|unbounded|infinite|endless)\b/i;
function* files(dir: string): Generator<string> {
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) yield* files(p); else if (/\.(ts|js|mjs|json|html|md|sql)$/.test(n) && !/\.test\.|\.node\.test\./.test(n) && n !== "package-lock.json") yield p;
  }
}
test("S09-R044 no shipped file promises unlimited imaging storage", () => {
  const hits: string[] = [];
  for (const f of files(ROOT)) { const t = readFileSync(f, "utf8"); if (PROMISE.test(t)) hits.push(relative(ROOT, f)); }
  assert.deepEqual(hits, []);
});
test("the guard pattern catches the promises it exists for", () => {
  for (const s of ["Unlimited imaging storage", "unlimited DICOM storage included", "storage is unlimited", "an infinite archive"]) assert.match(s, PROMISE, s);
  assert.doesNotMatch("Up to 100 GiB of imaging storage is included", PROMISE);
});
