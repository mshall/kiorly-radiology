// Kiorly Radiology adapter: shipped locale catalogues (app.js, ux.js, catalog-fr/es), permission catalogue and role grants, denominators.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { LOCALES, readJson } from "../lib.mjs";
const root = new URL("../../../", import.meta.url).pathname;
const pub = join(root, "apps/web/public");
export const product = { id: "radiology", name: { en: "Kiorly Radiology", ar: "كيورلي للأشعة", fr: "Kiorly Radiology", es: "Kiorly Radiology" }, root, docs: join(root, "Docs/guides/radiology") };
export const sharedShell = true;
const ts = createRequire(import.meta.url)("typescript");

/** String-valued properties of every `en`/`ar` catalogue literal in a script: `const T = { en: {...}, ar: {...} }`, `Object.assign(T.en, {...})`, `STRINGS = { en, ar }`. */
function catalogues(file) {
  const text = readFileSync(join(pub, file), "utf8"); const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const out = { en: {}, ar: {}, baseEn: {}, baseAr: {} };
  const take = (lang, obj, base = false) => { const tgt = base ? out[lang === "en" ? "baseEn" : "baseAr"] : out[lang]; for (const p of obj.properties) if (ts.isPropertyAssignment(p)) { const n = p.name.getText().replace(/^["']|["']$/g, ""); const v = p.initializer; if (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v)) tgt[n] = v.text; } };
  const visit = (n) => {
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isObjectLiteralExpression(n.initializer) && ["T", "STRINGS"].includes(n.name.getText())) for (const p of n.initializer.properties) if (ts.isPropertyAssignment(p) && ["en", "ar"].includes(p.name.getText()) && ts.isObjectLiteralExpression(p.initializer)) take(p.name.getText(), p.initializer, n.name.getText() === "T");
    if (ts.isCallExpression(n) && n.expression.getText() === "Object.assign" && n.arguments.length >= 2) { const a = n.arguments[0].getText(); const m = a.match(/^T\.(en|ar)$/); if (m && ts.isObjectLiteralExpression(n.arguments[1])) take(m[1], n.arguments[1]); }
    ts.forEachChild(n, visit);
  };
  visit(sf); return out;
}
let cache;
export async function loadResourcesAsync() {
  if (cache) return cache;
  const ux = catalogues("ux.js"), app = catalogues("app.js");
  const uxAll = catalogues("ux.js"); const res = { en: { ...app.baseEn, ...uxAll.baseEn, ...uxAll.en, ...app.en }, ar: { ...app.baseAr, ...uxAll.baseAr, ...uxAll.ar, ...app.ar }, fr: {}, es: {}, held: new Set() };
  for (const l of ["fr", "es"]) {
    const m = await import(pathToFileURL(join(pub, `i18n/catalog-${l}.js`)).href); const up = l.toUpperCase();
    for (const surf of ["ux", "app"]) for (const [k, v] of Object.entries(m[up][surf] ?? {})) if (typeof v === "string" && v.trim()) res[l][k] = v;
    for (const h of m[`HELD_${up}`]) res.held.add(h.replace(/^(app|ux)\./, ""));
  }
  return (cache = res);
}
export const loadResources = () => cache ?? (() => { throw new Error("call await preload() first"); })();
export const preload = loadResourcesAsync;
export function loadRbac() {
  const man = readFileSync(join(root, "packages/radiology-domain/src/manifest.ts"), "utf8");
  const permissions = [...man.slice(0, man.indexOf("capabilities:")).matchAll(/\{ key: "(radiology\.[\w.]+)", description/g)].map((m) => m[1]);
  const mob = readFileSync(join(root, "apps/api/src/mobile.ts"), "utf8"); const roles = {};
  for (const m of mob.matchAll(/^\s{2}(\w+): \{ permissions: \[([^\]]*)\]/gm)) roles[m[1]] = [...m[2].matchAll(/"([\w.]+)"/g)].map((x) => x[1]);
  return { permissions, roles };
}
export function extraFlags() {
  const man = readFileSync(join(root, "packages/radiology-domain/src/manifest.ts"), "utf8");
  return [...man.matchAll(/\{ key: "(radiology\.[\w.]+)", description: "[^"]*", defaultOn/g)].map((m) => m[1]);
}
export function extraPlans() { return ["radiology.access", "radiology.marketplace", "radiology.pacs.managed", "radiology.ai", "radiology.teleradiology"]; }
export const surfaceSource = (rel) => readFileSync(join(root, rel), "utf8");
export const shellFiles = () => ["apps/web/public/index.html", "apps/web/public/app.js", "apps/web/public/ux.js"];
// A catalogue key is shipped when its identifier is used by the screens (data-i, tr(), btn(), T[lang].key, or a key: property of a catalogue).
export const keyAlsoShipped = (key, text) => new RegExp(`(?:data-i[a]?="|\\btr\\(\"|\\bbtn\\(\"|\\bact\\(\"|\\.|\\b)${key}\\b\\s*(?::|"|,|\\))`).test(text) && !key.includes(".");
export function denominators() {
  const d = join(product.docs, "matrix");
  return { ui: readJson(join(d, "ui-actions.generated.json")), api: readJson(join(d, "api-actions.generated.json")), routes: readJson(join(d, "routes.generated.json")) };
}
export const openTemplate = {
  ar: (l) => `افتح تبويب ${l} من الشريط الجانبي. إذا ظهرت الأيقونات فقط فمرّر المؤشر على الأيقونة لترى اسمها، أو وسّع الشريط بالزر الأول في أعلاه.`,
  en: (l) => `Open the ${l} tab in the side rail. If the rail shows only icons, hold the pointer over an icon to see its name, or expand the rail with the first button at its top.`,
  fr: (l) => `Ouvrez l'onglet ${l} dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.`,
  es: (l) => `Abra la pestaña ${l} en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.`,
};
