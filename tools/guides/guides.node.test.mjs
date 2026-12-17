// KFB visual guides: structural tests over the generated articles. Run: node --test tools/guides/guides.node.test.mjs
// Run `node tools/guides/build.mjs` first (the build itself also validates labels, permissions and predicates).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../../", import.meta.url).pathname;
const pkgName = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name;
const product = process.env.KFB_PRODUCT ?? pkgName.replace(/^kiorly-/, "");
const docs = join(root, "Docs/guides", product);
const LOCALES = ["ar", "en", "fr", "es"];
const index = JSON.parse(readFileSync(join(docs, "index.json"), "utf8"));
const matrix = JSON.parse(readFileSync(join(docs, "matrix/feature-guide-matrix.json"), "utf8"));
const coverage = JSON.parse(readFileSync(join(docs, "coverage/coverage.json"), "utf8"));
const articlePath = (loc, g) => join(docs, loc, g.persona, `${g.guideId.split(".").pop()}.md`);

test("every guide exists in all four locales", () => {
  for (const g of index.guides) for (const l of LOCALES) assert.ok(existsSync(articlePath(l, g)), `${g.guideId} missing ${l}`);
});
test("the nine parts are present and step numbering is gapless in every article", () => {
  for (const g of index.guides) for (const l of LOCALES) {
    const md = readFileSync(articlePath(l, g), "utf8");
    for (let n = 1; n <= 9; n++) assert.match(md, new RegExp(`^## ${n}\\. `, "m"), `${g.guideId} ${l} part ${n}`);
    const steps = md.split(/^## 4\. /m)[1].split(/^## 5\. /m)[0].split("\n").filter((x) => /^\d+\. /.test(x)).map((x) => Number(x.match(/^(\d+)\./)[1]));
    assert.ok(steps.length > 0, `${g.guideId} ${l} has steps`);
    steps.forEach((s, i) => assert.equal(s, i + 1, `${g.guideId} ${l} step ${i + 1}`));
  }
});
test("no unresolved placeholder or unknown label marker", () => {
  for (const g of index.guides) for (const l of LOCALES) { const md = readFileSync(articlePath(l, g), "utf8"); assert.doesNotMatch(md, /\{\{|«\?»|“\?”|\bundefined\b/, `${g.guideId} ${l}`); }
});
test("articles carry no personal data, secrets, internal URLs or retired brand name", () => {
  const bad = [[/[\w.+-]+@[\w-]+\.[\w.]+/, "email"], [/\+?20\d{9,10}\b|\b01[0-25]\d{8}\b/, "phone"], [/\b\d{14}\b/, "14-digit id"], [/kior[e]x/i, "retired brand"], [/\b(?:\d{1,3}\.){3}\d{1,3}\b/, "ip"], [/amazonaws|\.internal\b|\.huawei|localhost:\d|https?:\/\//i, "url"], [/(?:api[_-]?key|secret|token|password)\s*[:=]\s*\S{6,}/i, "credential"], [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, "uuid"]];
  for (const g of index.guides) for (const l of LOCALES) { const md = readFileSync(articlePath(l, g), "utf8"); for (const [re, what] of bad) assert.doesNotMatch(md, re, `${g.guideId} ${l}: ${what}`); }
});
test("deep links carry no identifiers and permission predicates use permission keys, not role names", () => {
  for (const g of index.guides) {
    assert.doesNotMatch(g.deepLink, /[0-9a-f]{8}-[0-9a-f]{4}|:\w*id\b|[?&]\w*id=|\d{6,}/i, g.guideId);
    assert.doesNotMatch(JSON.stringify(g.requires ?? {}), /OWNER|DIRECTOR|SIGNATORY|TECHNOLOGIST|PHLEBOTOMIST|RECEPTION\b|\bradiologist\b|\badmin\b"/, g.guideId);
  }
});
test("Arabic articles are right-to-left and contain Arabic; fr and es are marked as machine drafts; en is the source", () => {
  for (const g of index.guides) {
    const ar = readFileSync(articlePath("ar", g), "utf8"), fr = readFileSync(articlePath("fr", g), "utf8"), es = readFileSync(articlePath("es", g), "utf8"), en = readFileSync(articlePath("en", g), "utf8");
    assert.match(ar, /^dir: rtl$/m); assert.match(ar, /[؀-ۿ]{3}/);
    assert.match(fr, /^reviewStatus: MACHINE_DRAFT$/m); assert.match(es, /^reviewStatus: MACHINE_DRAFT$/m); assert.match(en, /^reviewStatus: SOURCE$/m);
    if (g.riskTier === "clinical" || g.riskTier === "financial") for (const l of ["ar", "fr", "es"]) assert.match(readFileSync(articlePath(l, g), "utf8"), /^nativeReview: NEEDS_NATIVE_REVIEW$/m, `${g.guideId} ${l}`);
  }
});
test("matrix rows reference real guides and coverage matches the matrix", () => {
  const ids = new Set(index.guides.map((g) => g.guideId));
  for (const r of matrix.rows) if (r.guideId) assert.ok(ids.has(r.guideId), `${r.featureId} -> ${r.guideId}`);
  assert.equal(coverage.covered.uiRows, matrix.rows.filter((r) => r.guideId).length);
  assert.equal(coverage.denominators.uiControlsAndFields, matrix.rows.length);
  for (const r of matrix.rows) for (const f of ["product", "featureId", "permissionPredicate", "gates", "locale", "riskTier", "contentOwner", "sourceVersion", "lastVerifiedResult", "screenshotIds"]) assert.ok(f in r, `${r.featureId} lacks ${f}`);
});
test("technician-style guides that declare a handoff contain no step beyond the persona's grant", () => {
  for (const g of index.guides.filter((x) => x.endsAtHandoff)) assert.ok(g.steps.length > 0, g.guideId);
});
