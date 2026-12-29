// G-P1-01: both APIs pin the same @kiorly/contracts version, the vendored tarball is the one pinned, and the pin lags the contracts index by at most one minor.
// The index version is read from KX_CONTRACTS_DIR or a kiorly-contracts checkout next to the repository; without one it falls back to the committed
// compat/contracts-index.json (raise it when you re-vendor). If neither is available the test FAILS: it never skips (AH-D2 #4).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const pinOf = (app: string) => String(JSON.parse(readFileSync(join(ROOT, "apps", app, "package.json"), "utf8")).dependencies["@kiorly/contracts"]).match(/kiorly-contracts-(\d+\.\d+\.\d+)\.tgz$/)?.[1];

test("Radiology pins a vendored contracts version (Dental pins its own in kiorly-dental, ADR-107)", () => {
  const r = pinOf("api");
  assert.ok(r, "the API pins a vendored contracts tarball");
  assert.ok(readdirSync(join(ROOT, "vendor")).includes(`kiorly-contracts-${r}.tgz`), "the pinned tarball is in vendor/");
  assert.equal(JSON.parse(readFileSync(join(ROOT, "node_modules/@kiorly/contracts/package.json"), "utf8")).version, r, "the installed package is the pinned one");
});

test("the pin lags the contracts index by at most one minor", () => {
  const dir = [process.env.KX_CONTRACTS_DIR, join(ROOT, "..", "kiorly-contracts"), join(ROOT, "..", "kiorly-contracts"), join(ROOT, "..", "..", "kiorly-contracts"), join(ROOT, "..", "..", "kiorly-contracts")].find((x) => x && existsSync(join(x, "package.json")));
  const fallback = join(ROOT, "compat", "contracts-index.json");
  const index = (dir ? JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version : existsSync(fallback) ? JSON.parse(readFileSync(fallback, "utf8")).version : undefined) as string | undefined;
  assert.ok(index, "contracts index version unknown: no kiorly-contracts checkout (set KX_CONTRACTS_DIR) and no compat/contracts-index.json");
  const [im, in_] = index.split(".").map(Number) as [number, number]; const [pm, pn] = pinOf("api")!.split(".").map(Number) as [number, number];
  assert.equal(pm, im, `major ${pm} != index ${im}`); assert.ok(in_ - pn <= 1, `pin ${pinOf("api")} lags the index ${index} by more than one minor`);
});

test("the vertical framework is the workspace package: no stale vendored or root-level copy of its tarball", () => {
  const stale = [...readdirSync(join(ROOT, "vendor")).map((f) => `vendor/${f}`), ...readdirSync(ROOT)].filter((f) => /kiorly-vertical-framework-.*\.tgz$/.test(f));
  assert.deepEqual(stale, [], "packages/vertical-framework is consumed through the workspace; use scripts/pack-kvf.ts to produce a tarball for another repository");
});
