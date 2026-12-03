// G7 (version drift): both APIs must pin a @kiorex/pay-contract compatible with ^1.3.0, checked with the contract's own kiorly-pay-compat tool (as the Lab's CI does).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..");
const tool = join(dirname(createRequire(join(root, "apps/api/package.json")).resolve("@kiorex/pay-contract/package.json")), "scripts", "compat-check.mjs");
for (const app of ["apps/api", "apps/dental-api"]) test(`${app} pins @kiorex/pay-contract ^1.3.0 (kiorly-pay-compat)`, () => {
  const out = execFileSync(process.execPath, [tool, "--package", join(root, app, "package.json"), "--require", "^1.3.0"], { encoding: "utf8" });
  assert.match(out, /^OK .*@kiorex\/pay-contract 1\.\d+\.\d+/m);
});
