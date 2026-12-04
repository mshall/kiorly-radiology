// Kiorly Radiology uses the official Kiorly brand only (founder, 4 Dec 2026): the KVF brand guard on this app's web folder. Kiorly Dental runs the same
// check (checkBrand from the KVF tarball, product "dental") on its own pages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { checkBrand } from "../packages/vertical-framework/src/brand-guard.ts";

const web = fileURLToPath(new URL("../apps/web/public", import.meta.url));
test("Radiology web: official Kiorly marks and the Radiology lockup only; no home-made or edited logo", () => {
  assert.deepEqual(checkBrand({ webDir: web, brandDir: `${web}/brand`, product: "radiology" }), []);
});
