// D-AM (W351): the staff web's design tokens come from the vendored @kiorly/ui-components release (dist/static/kiorly-tokens.css), never from a hand edit.
// This repo has no bundler, so the served file apps/web/public/kiorly-tokens.css is a byte copy of the package file.
//   node scripts/sync-ui-tokens.ts           copy the package file into apps/web/public
//   node scripts/sync-ui-tokens.ts --check   exit 1 when the served file differs from the pinned package (used by test/ui-tokens-package.test.ts)
// To upgrade: replace vendor/kiorly-ui-components-<v>.tgz (verify its sha256 against the release SHA256SUMS.txt), change PINNED_TARBALL, run this script.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const PINNED_TARBALL = "vendor/kiorly-ui-components-0.10.0.tgz";
export const PACKAGE_FILE = "package/dist/static/kiorly-tokens.css";
const root = new URL("..", import.meta.url).pathname;
const served = join(root, "apps/web/public/kiorly-tokens.css");

export function packagedTokens(): Buffer {
  return execFileSync("tar", ["-xzOf", join(root, PINNED_TARBALL), PACKAGE_FILE], { maxBuffer: 16 * 1024 * 1024 });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const want = packagedTokens();
  if (process.argv.includes("--check")) {
    if (!readFileSync(served).equals(want)) { console.error("apps/web/public/kiorly-tokens.css differs from the pinned @kiorly/ui-components tokens; run: node scripts/sync-ui-tokens.ts"); process.exit(1); }
    console.log("kiorly-tokens.css matches", PINNED_TARBALL);
  } else { writeFileSync(served, want); console.log("wrote kiorly-tokens.css from", PINNED_TARBALL); }
}
