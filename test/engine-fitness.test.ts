// ADR-100 architecture fitness from the rules every Kiorly repo runs (@kiorly/engines/testkit archFitness): P1 engines are imported only through "@kiorly/engines";
// D1 no function body repeats a known engine function (token and structure hash against the fingerprints shipped in the package). This repository has no Nest modules, so M1 does not apply.
// Known violations live in test/engine-fitness-baseline.json (a ratchet: it may only shrink). Regenerate after a deliberate cleanup: UPDATE_BASELINE=1 npm run test:arch
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// the package's "./testkit" export is CommonJS; load it the way the Pharmacy suite does
const { archFitness } = createRequire(import.meta.url)("@kiorly/engines/testkit") as { archFitness: any };
const root = resolve(import.meta.dirname, ".."); const file = join(import.meta.dirname, "engine-fitness-baseline.json");
const baseline = (() => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return { engineImports: [], modules: [], duplicates: [] }; } })();
const r = archFitness.productFitness({ root, moduleRoots: [], baseline, typescriptFrom: [join(root, "tools", "ts-api")] });

test("scans the real runtime sources of both products", () => assert.ok(r.files > 40, `scanned ${r.files} files`));
test("regenerates the baseline on request", { skip: !process.env.UPDATE_BASELINE }, () => writeFileSync(file, JSON.stringify({ engineImports: r.engineImports.found, modules: r.modules.found, duplicates: r.duplicates.found }, null, 2) + "\n"));
test("P1: engines are imported only through the package index", { skip: !!process.env.UPDATE_BASELINE }, () => assert.deepEqual(r.engineImports.fresh, []));
test("D1: no function repeats an engine function (import it from @kiorly/engines)", { skip: !!process.env.UPDATE_BASELINE }, () => { assert.deepEqual(r.duplicates.fresh, []); assert.deepEqual(r.duplicates.found, [], "this repository carries no duplicate engine code"); });
test("the baselines only shrink", { skip: !!process.env.UPDATE_BASELINE }, () => assert.deepEqual([r.engineImports.fixed, r.duplicates.fixed], [[], []]));
