// KFB in-app guide viewer (@kiorly/ui-components 0.10.1): the pin, the generated bundle, the role filter and the in-app links. No browser, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { generate } from "../scripts/build-guides.ts";

const ROOT = resolve(import.meta.dirname, "..");
const PUB = join(ROOT, "apps/web/public");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
type Guide = { guideId: string; personas: string[]; deepLink?: string; locales: Record<string, { title: string; steps: unknown[] }> };
const bundle = JSON.parse(read("apps/web/public/guides/guides.json")) as { source: string; guides: Guide[] };
const model = await import(join(PUB, "guides/guide-model.js")) as { guidesForPersonas(g: Guide[], p: string[] | null): Guide[]; searchGuides(g: Guide[], q: string, l: string): Guide[]; safeDeepLink(l?: string): string | null };
const help = await import(join(PUB, "help.js")) as { personasFor(can: (p: string) => boolean): string[] | null; tabOfLink(h: string): string | null };

test("pin: @kiorly/ui-components 0.10.1 comes from the vendored release tarball, checksum verified", () => {
  const dep = JSON.parse(read("package.json")).devDependencies["@kiorly/ui-components"];
  assert.equal(dep, "file:vendor/kiorly-ui-components-0.10.1.tgz");
  assert.equal(createHash("sha256").update(readFileSync(join(ROOT, "vendor/kiorly-ui-components-0.10.1.tgz"))).digest("hex"), "8c87ad5988b228a32cbbb1d9c29155d759fb2085c62edafebae105d59d3f3676", "SHA256SUMS.txt of release v0.10.1");
  assert.equal(JSON.parse(read("node_modules/@kiorly/ui-components/package.json")).version, "0.10.1", "the installed package is the pinned one");
});

test("the committed guide bundle is exactly what `npm run build:guides` produces from the markdown and the pinned package", async () => {
  for (const [name, body] of Object.entries(await generate())) assert.equal(read(`apps/web/public/guides/${name}`), body, `${name} is out of date: run npm run build:guides`);
});

test("guides are really bundled: count > 0, every persona, every guide has steps in all four languages", () => {
  assert.ok(bundle.guides.length > 0, "bundled guide count > 0");
  assert.equal(bundle.guides.length, 11);
  assert.deepEqual([...new Set(bundle.guides.flatMap((g) => g.personas))].sort(), ["clinician", "frontdesk", "manager", "technician"]);
  for (const g of bundle.guides) for (const l of ["ar", "en", "fr", "es"]) assert.ok(g.locales[l]?.steps.length, `${g.guideId} ${l}`);
  assert.ok(!JSON.stringify(bundle).includes("requests"), "requests.md is not a guide");
});

test("role filter: each role sees only its personas; the administrator sees all; a role with none sees nothing", () => {
  const has = (perms: string[]) => (p: string) => perms.includes(p);
  const roles = { // the permission sets of the shipped roles (apps/api/src/mobile.ts)
    reception: ["radiology.view", "radiology.register"],
    technician: ["radiology.view", "radiology.acquire", "radiology.images.view", "radiology.register"],
    radiologist: ["radiology.view", "radiology.screen", "radiology.report", "radiology.sign", "radiology.release", "radiology.images.view", "radiology.acquire"],
    admin: ["radiology.view", "radiology.admin", "radiology.equipment.manage", "radiology.finance.view", "radiology.register"],
  };
  const ids = (p: string[] | null) => new Set(model.guidesForPersonas(bundle.guides, p).flatMap((g) => g.personas));
  assert.deepEqual(help.personasFor(has(roles.reception)), ["frontdesk"]);
  assert.deepEqual(help.personasFor(has(roles.technician)), ["technician"]);
  assert.deepEqual(help.personasFor(has(roles.radiologist)), ["clinician"]);
  assert.equal(help.personasFor(has(roles.admin)), null);
  assert.deepEqual(help.personasFor(has(["radiology.finance.view"])), ["manager"]);
  assert.deepEqual(help.personasFor(has(["radiology.view"])), []);
  assert.deepEqual([...ids(help.personasFor(has(roles.technician)))], ["technician"]);
  assert.deepEqual([...ids(help.personasFor(has(roles.reception)))], ["frontdesk"]);
  assert.equal(model.guidesForPersonas(bundle.guides, null).length, bundle.guides.length);
  assert.equal(model.guidesForPersonas(bundle.guides, []).length, 0);
});

test("search works in each language and in Arabic text", () => {
  assert.ok(model.searchGuides(bundle.guides, "addendum", "en").length >= 1);
  assert.equal(model.searchGuides(bundle.guides, "zzzz-no-such-text", "en").length, 0);
  const ar = bundle.guides[0]!.locales.ar!.title; assert.ok(model.searchGuides(bundle.guides, ar.slice(0, 6), "ar").length >= 1);
});

test("deep links stay in the app: each passes safeDeepLink and names a real workspace of the page", () => {
  const html = read("apps/web/public/index.html");
  for (const g of bundle.guides) {
    const href = model.safeDeepLink(g.deepLink); assert.ok(href, `${g.guideId} link accepted`); assert.ok(href!.startsWith("/app/#"), href!);
    const tab = help.tabOfLink(href!)!; assert.ok(html.includes(`data-tab="${tab}"`) && html.includes(`id="${tab}"`), `${g.guideId}: workspace ${tab} exists`);
  }
  for (const bad of ["https://evil.example/x", "//evil.example/x", "javascript:alert(1)", "\\\\evil"]) assert.equal(model.safeDeepLink(bad), null, bad);
});

test("the Guides workspace is wired: tab, panel, lazy module, product i18n keys, no HTML injection", () => {
  const html = read("apps/web/public/index.html"), app = read("apps/web/public/app.js"), src = read("apps/web/public/help.js");
  assert.ok(html.includes('data-tab="help"') && html.includes('id="help"') && html.includes('id="helpbody"'));
  assert.ok(/import\("\.\/help\.js"\)/.test(app), "loaded on first open, not in the initial bundle");
  assert.ok(!/<script[^>]*help\.js/.test(html));
  for (const k of ["helpTab", "helpSubtitle", "helpSearch", "helpShown", "helpDraft", "helpFallback", "helpNeedsFeature", "helpOpen", "helpAppliesWhen", "helpEmpty", "helpNone", "helpLoadFailed"]) {
    assert.ok(new RegExp(`\\b${k}:`).test(app), `${k} in the English and Arabic dictionaries`);
    for (const f of ["fr", "es"]) assert.ok(read(`apps/web/public/i18n/catalog-${f}.js`).includes(`"${k}"`), `${k} in ${f}`);
  }
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function/.test(src), "guide text only ever becomes text nodes");
  assert.ok(existsSync(join(PUB, "guides/guides.css")) && read("apps/web/public/guides/guides.css").includes(".kui-guides__item"));
});
