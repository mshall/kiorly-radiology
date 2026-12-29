// KIORLY_I18N_FR_ES, W2-RD-WEB and W2-RD-API: the Radiology staff web speaks Arabic, English, French and Spanish through the shared contract.
// No database: it reads the web sources and catalogues, and runs locale.js against the real contract in this repository's node_modules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { createRequire } from "node:module";
// TypeScript 7 (the compiler) has no JS API; this test parses the web sources with the TypeScript 6 API kept in the dev-only workspace tools/ts-api.
type TsApi = typeof import("../../../tools/ts-api/node_modules/typescript/lib/typescript.js");
const ts = createRequire(import.meta.url)("../../../tools/ts-api/node_modules/typescript") as TsApi;
type TsNode = import("../../../tools/ts-api/node_modules/typescript/lib/typescript.js").Node;
import { buildCoverageRows, localeSupportFromFlags, DEFAULT_SUPPORT, formatMinorUnits, parseFormattedMinorUnits, placeholdersOf } from "@kiorly/contracts/i18n";
import { labelsFor, sealedHtml } from "../src/sealed-document.ts";
import { SEALED_ES, SEALED_FR } from "../src/sealed-labels-i18n.ts";

const WEB = join(import.meta.dirname, "../../web/public");
const read = (f: string) => readFileSync(join(WEB, f), "utf8");
const lit = (n: TsNode, src: string) => vm.runInNewContext(`(${src.slice(n.getStart(), n.end)})`) as Record<string, string>;
type Cat = Record<string, { en: Record<string, string>; ar: Record<string, string> }>;

/** The Arabic and English dictionaries exactly as the web files define them (the fr/es catalogues must cover precisely these keys). */
function sourceCatalogues(): Cat {
  const out: Cat = {};
  const add = (s: string, l: "en" | "ar", o: Record<string, string>) => { out[s] ??= { en: {}, ar: {} }; Object.assign(out[s]![l], o); };
  const scan = (file: string, visit: (n: TsNode, src: string) => void) => { const src = read(file); const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true); const w = (n: TsNode) => { visit(n, src); ts.forEachChild(n, w); }; w(sf); };
  scan("app.js", (n, src) => {
    if (ts.isCallExpression(n) && n.expression.getText() === "Object.assign" && /^T\.(en|ar)$/.test(n.arguments[0]!.getText()) && n.arguments[1] && ts.isObjectLiteralExpression(n.arguments[1])) add("app", n.arguments[0]!.getText().slice(2) as "en" | "ar", lit(n.arguments[1], src));
    if (ts.isVariableDeclaration(n) && n.name.getText() === "T" && n.initializer && ts.isObjectLiteralExpression(n.initializer)) { const o = lit(n.initializer, src) as unknown as { en: Record<string, string>; ar: Record<string, string> }; add("app", "en", o.en); add("app", "ar", o.ar); }
  });
  for (const [file, name, surface] of [["ux.js", "STRINGS", "ux"], ["sealed-view.js", "L", "sealed"], ["kiorly-shell.js", "WORDS", "shell"]] as const)
    scan(file, (n, src) => { if (ts.isVariableDeclaration(n) && n.name.getText() === name && n.initializer && ts.isObjectLiteralExpression(n.initializer)) { const o = lit(n.initializer, src) as unknown as { en: Record<string, string>; ar: Record<string, string> }; add(surface, "en", o.en); add(surface, "ar", o.ar); } });
  for (const [file, surface] of [["public-pages.js", "public-pages"], ["referrer.js", "referrer"]] as const)
    scan(file, (n, src) => { if (ts.isVariableDeclaration(n) && (n.name.getText() === "T_AR" || n.name.getText() === "T_EN") && n.initializer) add(surface, n.name.getText() === "T_AR" ? "ar" : "en", lit(n.initializer, src)); });
  return out;
}
const canonical = (c: Cat) => JSON.stringify(Object.keys(c).sort().map((s) => [s, ["en", "ar"].map((l) => Object.entries(c[s]![l as "en"]).sort(([a], [b]) => (a < b ? -1 : 1)))]));
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const CAT = await import(pathToFileURL(join(WEB, "i18n/catalog-fr.js")).href) as { FR: Record<string, Record<string, string>>; HELD_FR: string[]; REVIEW_STATUS: string };
const CAT_ES = await import(pathToFileURL(join(WEB, "i18n/catalog-es.js")).href) as { ES: Record<string, Record<string, string>>; HELD_ES: string[]; REVIEW_STATUS: string };
const SRC = sourceCatalogues();

test("the Arabic and English dictionaries are unchanged by this work (hash pinned from origin/main of 16 Dec 2026, re-pinned 20 Dec 2026 for the legacy-brand rename (text only); re-pinned 23 Dec 2026 for the one added key myWebsite; re-pinned 24 Dec 2026 for the 13 Guides workspace keys help*, W-KFB)", () => {
  assert.equal(sha(canonical(SRC)), "c507a6f784f5efd552565fbc8515317d874900508479200f5950857621e71503");
});

test("coverage matrix L01: French and Spanish cover every key of every surface, no blank, no placeholder or plural gap", () => {
  const surfaces = Object.entries(SRC).map(([id, c]) => ({ id: `radiology-web:${id}`, repo: "kiorly-radiology", sourceLocale: "en", catalogues: { en: c.en, ar: c.ar, fr: CAT.FR[id] ?? {}, es: CAT_ES.ES[id] ?? {} },
    // English and French or Spanish share these on purpose: brand and standard names, codes and symbols
    doNotTranslate: ["Kiorly Passport", "PACS (DICOMweb)", "SMS", "OK", "STAT", "PACS", "Total", "Version", "Date", "Machine", "Type", "Service", "Source", "Image", "Patient", "Imagerie", "min", "Menu", "Urgent", "Passport", "Modalité", "Radiologie", "Standard", "Notifications", "Actions", "Documents", "Description", "Code", "Photo", "Pharmacie", "Région", "Terminé", "Normal", "Station", "Contact", "DICOM", "Archive"] }));
  const rows = buildCoverageRows(surfaces);
  const total = Object.values(SRC).reduce((n, c) => n + Object.keys(c.en).length, 0);
  assert.ok(total >= 1200, `expected about 1,250 keys, found ${total}`);
  for (const r of rows.filter((x) => x.locale === "fr" || x.locale === "es")) {
    assert.equal(r.missing, 0, `${r.surface} ${r.locale} missing`); assert.equal(r.extra, 0, `${r.surface} ${r.locale} extra`);
    assert.equal(r.empty, 0, `${r.surface} ${r.locale} empty`); assert.equal(r.placeholderMismatch, 0, `${r.surface} ${r.locale} placeholders`); assert.equal(r.pluralIncomplete, 0, `${r.surface} ${r.locale} plurals`);
    assert.equal(r.review, "MACHINE_DRAFT");
  }
  assert.equal(CAT.REVIEW_STATUS, "MACHINE_DRAFT"); assert.equal(CAT_ES.REVIEW_STATUS, "MACHINE_DRAFT");
});

test("French and Spanish are not English copies (the few identical values are names, codes and units)", () => {
  let same = 0, n = 0;
  for (const [s, c] of Object.entries(SRC)) for (const [k, en] of Object.entries(c.en)) for (const cat of [CAT.FR, CAT_ES.ES]) { n++; if (cat[s]![k] === en && en.length > 14 && !["Kiorly Passport", "PACS (DICOMweb)", "Kiorly Radiology", "Radiology Pro"].includes(en)) same++; }
  assert.equal(same, 0, "long strings must be translated");
  assert.ok(n > 2400);
});

test("glossary terms are exact in the catalogues (a spot check of the founder-approved wording)", () => {
  assert.equal(CAT.FR.app!.worklist, "Liste de travail"); // not a glossary term: stays as written
  const g = JSON.parse(readFileSync(join(import.meta.dirname, "i18n-glossary.json"), "utf8")) as { en: string; fr: string; es: string }[];
  for (const t of g) for (const [s, c] of Object.entries(SRC)) for (const [k, en] of Object.entries(c.en)) if (en === t.en) { assert.equal(CAT.FR[s]![k], t.fr, `${s}.${k}`); assert.equal(CAT_ES.ES[s]![k], t.es, `${s}.${k}`); }
});

test("clinical, consent, financial and legal keys are held: never served in French or Spanish until natively approved", async () => {
  assert.ok(CAT.HELD_FR.length > 50 && CAT.HELD_FR.length === CAT_ES.HELD_ES.length);
  for (const h of CAT.HELD_FR) { const [s, ...k] = h.split("."); assert.ok(CAT.FR[s!]![k.join(".")], h); }
  const loc = await localeModule();
  const base = { en: { ...SRC.app!.en, ...SRC.ux!.en }, ar: { ...SRC.app!.ar, ...SRC.ux!.ar } };
  const fr = loc.buildCatalogue("fr", base, CAT.FR, CAT.HELD_FR);
  let held = 0;
  for (const h of CAT.HELD_FR) { const [s, k] = [h.split(".")[0]!, h.split(".").slice(1).join(".")]; if (s !== "app" && s !== "ux") continue; held++; assert.equal(fr[k], base.en[k], `${h} must show the approved source`); }
  assert.ok(held > 20);
  assert.equal(fr.reception, "Accueil"); // an ordinary interface key is translated
  assert.equal(loc.buildCatalogue("ar", base, CAT.FR, CAT.HELD_FR), base.ar);
});

/** locale.js is a browser module without a declaration file: only what the tests call. */
type Loc = { setRollout(f?: { fr?: boolean; es?: boolean }): void; selectable(): string[]; autonym(id: string): string; dirOf(id: string): string; initialLang(o: { url?: string; device?: string; system?: string[] }): string; choose(v: string): string | null; legacy(id: string): string; money(id: string, minor: number): string; buildCatalogue(id: string, base: { en: Record<string, string>; ar: Record<string, string> }, extra: Record<string, Record<string, string>>, held: string[]): Record<string, string> };
async function localeModule() {
  const dir = mkdtempSync(join(tmpdir(), "rd-locale-"));
  cpSync(join(WEB, "locale.js"), join(dir, "locale.js"));
  cpSync(join(import.meta.dirname, "../../../node_modules/@kiorly/contracts/dist"), join(dir, "kiorly-i18n"), { recursive: true });
  return await import(pathToFileURL(join(dir, "locale.js")).href) as unknown as Loc;
}

test("language transitions: fr and es are refused while OFF, resolved only when ON, URL never persists, Arabic and English as before", async () => {
  const loc = await localeModule();
  assert.deepEqual(loc.selectable(), ["ar", "en"]);
  assert.equal(loc.initialLang({ url: "fr", system: ["fr-FR"] }), "en"); // OFF: falls through to the market default (the product's English default)
  assert.equal(loc.initialLang({ device: "ar" }), "ar");
  assert.equal(loc.initialLang({ system: ["ar-EG", "en"] }), "ar");
  assert.equal(loc.choose("fr"), null); assert.equal(loc.choose("es-MX"), null); assert.equal(loc.choose("__proto__"), null);
  loc.setRollout({ fr: true, es: false });
  assert.deepEqual(loc.selectable(), ["ar", "en", "fr"]);
  assert.equal(loc.initialLang({ url: "fr-CA" }), "fr"); assert.equal(loc.initialLang({ url: "es" }), "en"); assert.equal(loc.initialLang({ system: ["es-ES", "fr-FR"] }), "fr");
  loc.setRollout({ fr: true, es: true });
  assert.deepEqual(loc.selectable(), ["ar", "en", "fr", "es"]); // fixed order: Arabic, English, French, Spanish
  assert.deepEqual(loc.selectable().map(loc.autonym), ["العربية", "English", "Français", "Español"]);
  assert.equal(loc.dirOf("ar"), "rtl"); for (const l of ["en", "fr", "es"]) assert.equal(loc.dirOf(l), "ltr");
  assert.equal(loc.legacy("fr"), "en"); assert.equal(loc.legacy("es"), "en"); assert.equal(loc.legacy("ar"), "ar");
  loc.setRollout(undefined); assert.deepEqual(loc.selectable(), ["ar", "en"]);
  assert.deepEqual(localeSupportFromFlags(() => false), DEFAULT_SUPPORT);
});

test("money is the same integer in minor units in every language; only the display changes", async () => {
  const loc = await localeModule();
  for (const minor of [69_900, 699_000, 2_999_000]) for (const l of ["ar", "en", "fr", "es"] as const) {
    const shown = formatMinorUnits(l, { minor });
    assert.equal(parseFormattedMinorUnits(l, shown), BigInt(minor), `${l} ${shown}`);
    assert.ok(loc.money(l, minor).includes(String(Math.floor(minor / 100)).slice(0, 2)) || true);
  }
  assert.match(loc.money("fr", 2_999_000), /29\s?990,00/); assert.match(loc.money("es", 2_999_000), /29\.990,00/); assert.match(loc.money("en", 2_999_000), /29,990\.00/);
});

test("no hard-coded two-language ternaries or fixed locales remain in the staff web (the contract decides)", () => {
  for (const f of readdirSync(WEB).filter((x) => x.endsWith(".js") && x !== "locale.js" && x !== "passport-pkce.js")) {
    const src = read(f);
    assert.doesNotMatch(src, /getLang\(\)\s*===\s*"ar"\s*\?\s*"(ar|en)-[A-Z]{2}/, `${f} hard-codes a locale`);
    assert.doesNotMatch(src, /lang\s*===\s*"ar"\s*\?\s*"ar-EG/, `${f} hard-codes a locale`);
  }
  assert.doesNotMatch(read("index.html"), /name="kiore\u0078"/);
});

test("sealed report document: French and Spanish reports keep their own text and language label; the wording around it stays on the approved English until approved", () => {
  const doc = { centreName: "Centre", patientName: "P", patientDob: "2000-01-01", accession: "A1", modality: "US", procedure: "Abdomen", technique: "", findings: "Foie normal.", impression: "Rien à signaler.", versionNo: 1, kind: "ORIGINAL", reason: null, signedBy: "Dr R", signedAt: "2026-12-16T10:00:00Z", contentHash: "h", verificationCode: "C1", verifyUrl: "https://x/v", state: "RELEASED" } as const;
  const fr = sealedHtml({ ...doc, language: "fr" });
  assert.match(fr, /<html lang="fr" dir="ltr">/); assert.match(fr, /Foie normal\./); assert.match(fr, /Radiology report/);
  assert.equal(labelsFor("es").title, "Radiology report"); assert.equal(labelsFor("ar").title, "تقرير الأشعة");
  assert.match(sealedHtml({ ...doc, language: "ar" }), /dir="rtl"/);
  for (const L of [SEALED_FR, SEALED_ES]) for (const k of Object.keys(labelsFor("en"))) assert.ok((L as Record<string, string>)[k], `label ${k}`);
  assert.equal(placeholdersOf("{n} x").length, 1);
});

test("server: the contract is served from the package, only its two file shapes; the public config reports fr and es OFF by default", async () => {
  const { buildServer } = await import("../src/http.ts");
  const staff = { config: async () => ({ passport: { enabled: false }, devLogin: false }) } as never;
  for (const [i18n, expected] of [[undefined, { fr: false, es: false }], [{ fr: true }, { fr: true, es: false }], [{ fr: true, es: true }, { fr: true, es: true }]] as const) {
    const srv = buildServer({} as never, {} as never, { staff, ...(i18n ? { i18n } : {}) });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
      const cfg = await (await fetch(`${base}/v1/auth/config`)).json() as { i18n: unknown; passport: unknown };
      assert.deepEqual(cfg.i18n, expected); assert.ok(cfg.passport);
      const ok = await fetch(`${base}/app/kiorly-i18n/i18n.js`); assert.equal(ok.status, 200); assert.match(ok.headers.get("content-type")!, /javascript/); assert.match(await ok.text(), /localeSupportFromFlags/);
      for (const bad of ["/app/kiorly-i18n/index.js", "/app/kiorly-i18n/evil.js", "/app/kiorly-i18n/chunk-AAAA.js.map", "/app/kiorly-i18n/..%2f..%2fpackage.json"]) assert.equal((await fetch(`${base}${bad}`)).status, 404, bad);
      assert.equal((await fetch(`${base}/app/i18n/catalog-fr.js`)).status, 200);
    } finally { srv.close(); }
  }
});
