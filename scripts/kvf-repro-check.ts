// Reproducibility check for the Vertical Framework tarball (D-F, W48): packs twice from the same commit (pack-kvf.ts rebuilds from source each time) and requires byte-identical tarballs.
//   node scripts/kvf-repro-check.ts                    pack twice, compare, print the sha256
//   node scripts/kvf-repro-check.ts --expect <sha256>  also require that digest (prove a published tarball is rebuildable at its source commit)
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const expect = process.argv[2] === "--expect" ? (process.argv[3] ?? "").toLowerCase() : undefined;
if (process.argv[2] === "--expect" && !/^[0-9a-f]{64}$/.test(expect ?? "")) { console.error("--expect needs a 64 character lowercase hex sha256"); process.exit(2); }
const tmp = mkdtempSync(join(tmpdir(), "kvf-repro-"));
try {
  const shas = ["a", "b"].map((round) => {
    const out = join(tmp, round);
    const file = execFileSync(process.execPath, [join(root, "scripts/pack-kvf.ts"), out], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim().split("\n").at(-1)!;
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  });
  console.log(`build 1 sha256 ${shas[0]}\nbuild 2 sha256 ${shas[1]}`);
  if (shas[0] !== shas[1]) { console.error("NOT REPRODUCIBLE: two packs of the same source differ"); process.exit(1); }
  if (expect && expect !== shas[0]) { console.error(`MISMATCH: rebuilt ${shas[0]} but expected ${expect}`); process.exit(1); }
  console.log(expect ? "reproducible and equal to the expected digest" : "reproducible");
} finally { rmSync(tmp, { recursive: true, force: true }); }
