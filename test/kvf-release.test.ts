// D-F (W48): the Vertical Framework must pack reproducibly with an exactly pinned compiler, and its package version must not be reused for different content.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const pkg = JSON.parse(readFileSync(new URL("../packages/vertical-framework/package.json", import.meta.url), "utf8")) as { version: string; devDependencies?: Record<string, string> };

test("vertical-framework pins typescript to an exact version", () => {
  assert.match(pkg.devDependencies?.typescript ?? "", /^\d+\.\d+\.\d+$/);
});

test("vertical-framework is past 2.1.0 (2.0.0 is the published tarball of commit 113f773; 2.0.1 was never published; 2.1.0 is on main; later source needs a new version)", () => {
  const [maj, min, pat] = pkg.version.split(".").map(Number) as [number, number, number];
  assert.ok(maj > 2 || (maj === 2 && (min > 1 || (min === 1 && pat > 0))), `version ${pkg.version} would re-use 2.0.0, 2.0.1 or 2.1.0 for changed content`);
});

test("two packs of the same source are byte-identical", () => {
  const out = execFileSync(process.execPath, ["scripts/kvf-repro-check.ts"], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" });
  assert.match(out, /reproducible/);
});
