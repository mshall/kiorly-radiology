// G-P1-01: both APIs pin the same @kiorex/contracts version, the vendored tarball is the one pinned, and the pin lags the contracts index by at most one minor.
// The index is read from KX_CONTRACTS_DIR or a kiorex-contracts checkout next to the repository; without one that check is skipped (and says so).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const pinOf = (app: string) => String(JSON.parse(readFileSync(join(ROOT, "apps", app, "package.json"), "utf8")).dependencies["@kiorex/contracts"]).match(/kiorex-contracts-(\d+\.\d+\.\d+)\.tgz$/)?.[1];

test("Radiology and Dental pin the same contracts version and it is vendored", () => {
  const r = pinOf("api"), d = pinOf("dental-api");
  assert.ok(r && d, "both APIs pin a vendored contracts tarball"); assert.equal(r, d, "one pin for the whole repository");
  assert.ok(readdirSync(join(ROOT, "vendor")).includes(`kiorex-contracts-${r}.tgz`), "the pinned tarball is in vendor/");
  assert.equal(JSON.parse(readFileSync(join(ROOT, "node_modules/@kiorex/contracts/package.json"), "utf8")).version, r, "the installed package is the pinned one");
});

test("the pin lags the contracts index by at most one minor", (t) => {
  const dir = [process.env.KX_CONTRACTS_DIR, join(ROOT, "..", "kiorex-contracts"), join(ROOT, "..", "..", "kiorex-contracts")].find((x) => x && existsSync(join(x, "package.json")));
  if (!dir) return t.skip("no kiorex-contracts checkout beside the repository (set KX_CONTRACTS_DIR)");
  const index = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version as string;
  const [im, in_] = index.split(".").map(Number) as [number, number]; const [pm, pn] = pinOf("api")!.split(".").map(Number) as [number, number];
  assert.equal(pm, im, `major ${pm} != index ${im}`); assert.ok(in_ - pn <= 1, `pin ${pinOf("api")} lags the index ${index} by more than one minor`);
});
