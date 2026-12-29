// Packs the Kiorly Vertical Framework (KVF) as a versioned tarball for a vertical that lives in its own repository (Kiorly Dental, ADR on the dental
// repository split). Compiled JS + declarations (Node does not strip types under node_modules), plus web/: the shared staff web design system files
// (kiorly-ui.css, theme.js, passport-pkce.js, fonts/, brand/: the official Kiorly marks and product lockups with BRAND-CHECKSUMS.json) taken from apps/web/public, so the other vertical serves them from the package instead of a copy.
// Usage: node scripts/pack-kvf.ts <out-dir>   -> <out-dir>/kiorly-vertical-framework-<version>.tgz
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, ".."), kvf = join(root, "packages/vertical-framework"), out = resolve(process.argv[2] ?? join(root, "dist-kvf"));
const pkg = JSON.parse(readFileSync(join(kvf, "package.json"), "utf8")) as { name: string; version: string; devDependencies?: Record<string, string> };
// D-F (W48): the compiler is pinned exactly in packages/vertical-framework/package.json and the installed one must be that version, so the same commit always packs to the same bytes.
const pinnedTsc = pkg.devDependencies?.typescript ?? "";
if (!/^\d+\.\d+\.\d+$/.test(pinnedTsc)) throw new Error(`packages/vertical-framework devDependencies.typescript must be an exact version, got "${pinnedTsc}"`);
const installedTsc = (JSON.parse(readFileSync(join(root, "node_modules/typescript/package.json"), "utf8")) as { version: string }).version;
if (installedTsc !== pinnedTsc) throw new Error(`installed typescript ${installedTsc} != pinned ${pinnedTsc}; run npm ci`);
const sourceCommit = (() => { try { return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(); } catch { return "unknown"; } })();
const stage = mkdtempSync(join(tmpdir(), "kvf-pack-"));
try {
  execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", join(kvf, "tsconfig.build.json"), "--outDir", join(stage, "dist")], { stdio: "inherit" });
  // declarations keep the source's ".ts" specifiers; point them at the emitted files so any consumer resolves them
  for (const f of readdirSync(join(stage, "dist")).filter((x) => x.endsWith(".d.ts"))) { const p = join(stage, "dist", f); writeFileSync(p, readFileSync(p, "utf8").replace(/(from\s+"\.{1,2}\/[^"]+)\.ts"/g, '$1.js"').replace(/(import\("\.{1,2}\/[^"]+)\.ts"\)/g, '$1.js")')); }
  mkdirSync(join(stage, "web"));
  for (const f of ["kiorly-ui.css", "kiorly-tokens.css", "kiorly-brand.css", "theme.js", "passport-pkce.js", "kiorly-tour.js", "fonts", "brand"]) cpSync(join(root, "apps/web/public", f), join(stage, "web", f), { recursive: true });
  writeFileSync(join(stage, "PROVENANCE.json"), JSON.stringify({ name: pkg.name, version: pkg.version, sourceRepository: "mshall/kiorly-radiology", sourcePath: "packages/vertical-framework", sourceCommit, compiler: `typescript@${installedTsc}` }, null, 2) + "\n");
  writeFileSync(join(stage, "package.json"), JSON.stringify({
    name: pkg.name, version: pkg.version, type: "module", description: "Kiorly Vertical Framework (KVF), packed from kiorly-radiology for verticals in their own repositories.",
    main: "dist/index.js", types: "dist/index.d.ts", exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" }, "./web/*": "./web/*", "./package.json": "./package.json" },
    files: ["dist", "web", "PROVENANCE.json"], license: "UNLICENSED",
  }, null, 2) + "\n");
  mkdirSync(out, { recursive: true });
  const name = execFileSync("npm", ["pack", "--silent", "--pack-destination", out], { cwd: stage, encoding: "utf8" }).trim().split("\n").at(-1)!;
  console.log(join(out, name));
} finally { rmSync(stage, { recursive: true, force: true }); }
