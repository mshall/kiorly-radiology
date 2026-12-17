// KFB visual guides: shared tooling (no product code imports). One article = one JSON source in Docs/guides/<product>/src/*.json.
// Steps carry label KEYS only; the shipped text per locale is resolved from the product's own locale resources, so a control name can never be invented.
import { readFileSync, existsSync } from "node:fs";

export const LOCALES = ["ar", "en", "fr", "es"];
export const DIR = { ar: "rtl", en: "ltr", fr: "ltr", es: "ltr" };
/** Review status of each locale (KFB rule: fr/es are MACHINE_DRAFT; clinical, result, release and financial copy needs a native review). */
export const REVIEW = { en: "SOURCE", ar: "SOURCE_REVIEW_PENDING", fr: "MACHINE_DRAFT", es: "MACHINE_DRAFT" };
export const RISK_NEEDS_NATIVE = new Set(["clinical", "financial"]);

/** Predicate: {perm} {anyPerm:[]} {allPerm:[]} {flag} {plan} {state} {mode} {not} {all:[]} {any:[]}. ctx = { perms:Set, flags:Set, plans:Set, states:Set, mode:string } */
export function evalPredicate(p, ctx) {
  if (p == null || p === true) return true;
  if (p.all) return p.all.every((x) => evalPredicate(x, ctx));
  if (p.any) return p.any.some((x) => evalPredicate(x, ctx));
  if ("not" in p) return !evalPredicate(p.not, ctx);
  if (p.perm) return ctx.perms.has(p.perm);
  if (p.anyPerm) return p.anyPerm.some((x) => ctx.perms.has(x));
  if (p.allPerm) return p.allPerm.every((x) => ctx.perms.has(x));
  if (p.flag) return ctx.flags.has(p.flag);
  if (p.plan) return ctx.plans.has(p.plan);
  if (p.state) return ctx.states.has(p.state);
  if (p.mode) return ctx.mode === p.mode;
  throw new Error("unknown predicate " + JSON.stringify(p));
}
export function predicateKeys(p, acc = { perms: new Set(), flags: new Set(), plans: new Set(), states: new Set(), modes: new Set() }) {
  if (!p || p === true) return acc;
  for (const k of ["all", "any"]) if (p[k]) p[k].forEach((x) => predicateKeys(x, acc));
  if (p.not) predicateKeys(p.not, acc);
  if (p.perm) acc.perms.add(p.perm);
  for (const k of ["anyPerm", "allPerm"]) if (p[k]) p[k].forEach((x) => acc.perms.add(x));
  if (p.flag) acc.flags.add(p.flag);
  if (p.plan) acc.plans.add(p.plan);
  if (p.state) acc.states.add(p.state);
  if (p.mode) acc.modes.add(p.mode);
  return acc;
}
export const predicateWords = (p, loc, words) => {
  if (!p || p === true) return "";
  if (p.all) return p.all.map((x) => predicateWords(x, loc, words)).join(` ${words.and[loc]} `);
  if (p.any) return p.any.map((x) => predicateWords(x, loc, words)).join(` ${words.or[loc]} `);
  if (p.not) { const n = p.not; if (n.perm) return `${words.noPerm[loc]} ${n.perm}`; if (n.flag) return `${words.flagOff[loc]} ${n.flag}`; return `${words.not[loc]} (${predicateWords(n, loc, words)})`; }
  if (p.perm) return `${words.perm[loc]} ${p.perm}`;
  if (p.anyPerm) return p.anyPerm.map((k) => `${words.perm[loc]} ${k}`).join(` ${words.or[loc]} `);
  if (p.allPerm) return p.allPerm.map((k) => `${words.perm[loc]} ${k}`).join(` ${words.and[loc]} `);
  if (p.flag) return `${words.flag[loc]} ${p.flag}`;
  if (p.plan) return `${words.plan[loc]} ${p.plan}`;
  if (p.state) return words.state[p.state]?.[loc] ?? p.state;
  if (p.mode) return words.mode[p.mode]?.[loc] ?? p.mode;
  return "";
};

/** Drops steps whose predicate is false and renumbers the rest 1..n with no gap. Branch steps with `insertAfter` are placed after that step id. */
export function resolveSteps(guide, ctx) {
  const base = guide.steps.filter((s) => !s.insertAfter);
  const inserts = guide.steps.filter((s) => s.insertAfter);
  const ordered = [];
  for (const s of base) { ordered.push(s); for (const i of inserts.filter((x) => x.insertAfter === s.id)) ordered.push(i); }
  const kept = ordered.filter((s) => evalPredicate(s.when, ctx));
  return kept.map((s, i) => ({ ...s, n: i + 1 }));
}

/** Step sentence templates: software operation only. */
const Q = { ar: ["«", "»"], en: ["“", "”"], fr: ["« ", " »"], es: ["«", "»"] };
export const q = (loc, s) => `${Q[loc][0]}${s}${Q[loc][1]}`;
export const TEMPLATES = {
  open:   { ar: (l) => `افتح ${l} من القائمة الجانبية.`, en: (l) => `Open ${l} in the sidebar.`, fr: (l) => `Ouvrez ${l} dans le menu latéral.`, es: (l) => `Abra ${l} en el menú lateral.` },
  click:  { ar: (l) => `اضغط على ${l}.`, en: (l) => `Select ${l}.`, fr: (l) => `Sélectionnez ${l}.`, es: (l) => `Seleccione ${l}.` },
  enter:  { ar: (l, x) => `اكتب ${x} في خانة ${l}.`, en: (l, x) => `Type ${x} in ${l}.`, fr: (l, x) => `Saisissez ${x} dans le champ ${l}.`, es: (l, x) => `Escriba ${x} en el campo ${l}.` },
  choose: { ar: (l, x) => `اختر ${x} من ${l}.`, en: (l, x) => `Choose ${x} in ${l}.`, fr: (l, x) => `Choisissez ${x} dans ${l}.`, es: (l, x) => `Elija ${x} en ${l}.` },
  check:  { ar: (l) => `فعّل خانة الاختيار ${l}.`, en: (l) => `Tick ${l}.`, fr: (l) => `Cochez ${l}.`, es: (l) => `Marque ${l}.` },
  scan:   { ar: (l, x) => `امسح ${x} ضوئيًا في خانة ${l}، أو اكتبه.`, en: (l, x) => `Scan ${x} in ${l}, or type it.`, fr: (l, x) => `Scannez ${x} dans le champ ${l}, ou saisissez-le.`, es: (l, x) => `Escanee ${x} en el campo ${l}, o escríbalo.` },
  pick:   { ar: (l, x) => `اختر ${x} من ${l}.`, en: (l, x) => `Pick ${x} from ${l}.`, fr: (l, x) => `Choisissez ${x} dans ${l}.`, es: (l, x) => `Elija ${x} en ${l}.` },
  within: { ar: (l, x) => `في نافذة ${l}: ${x}.`, en: (l, x) => `In ${l}: ${x}.`, fr: (l, x) => `Dans ${l} : ${x}.`, es: (l, x) => `En ${l}: ${x}.` },
  look:   { ar: (l, x) => `راجع ${l}${x ? `: ${x}` : ""}.`, en: (l, x) => `Check ${l}${x ? `: ${x}` : ""}.`, fr: (l, x) => `Vérifiez ${l}${x ? ` : ${x}` : ""}.`, es: (l, x) => `Revise ${l}${x ? `: ${x}` : ""}.` },
};

/** Locale resources of a product: load(locale) -> flat key->string map plus held-key set (fr/es fall back to the English source for held keys). */
export function flatten(o, pre = "", out = {}) { for (const [k, v] of Object.entries(o)) { const p = pre ? `${pre}.${k}` : k; if (v && typeof v === "object") flatten(v, p, out); else out[p] = String(v); } return out; }
export function readJson(p) { return JSON.parse(readFileSync(p, "utf8")); }
export function heldSet(mask, pre = "", out = new Set()) { for (const [k, v] of Object.entries(mask)) { const p = pre ? `${pre}.${k}` : k; if (v === true) out.add(p); else if (v && typeof v === "object") heldSet(v, p, out); } return out; }

export function resolveLabel(res, loc, key) {
  const own = res[loc]?.[key];
  const held = (loc === "fr" || loc === "es") && res.held?.has(key);
  if (own && !held) return { text: own, fallback: false };
  const en = res.en?.[key];
  if (en) return { text: en, fallback: loc !== "en", held: Boolean(held) };
  return null;
}
export const exists = (res, key) => res.en?.[key] !== undefined;
export const fill = (s, vars = {}) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "…");
