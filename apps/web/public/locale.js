// The four-language layer of the Radiology staff web (programme KIORLY_I18N_FR_ES, W2-RD-WEB). One place knows the languages: it is the shared
// contract (@kiorly/contracts/i18n, served from the installed package at ./kiorly-i18n/, never copied). Arabic and English behave exactly as before;
// French and Spanish are selectable only while the server reports their rollout flag ON (platform.i18n_fr, platform.i18n_es: both OFF by default).
import { LOCALE_IDS, DEFAULT_SUPPORT, localeDef, localeSupportFromFlags, resolveLocale, explicitLocaleChoice, intlLocale, formatMinorUnits, pickText } from "./kiorly-i18n/i18n.js";

export const STORAGE_KEY = "rm_lang";
let support = DEFAULT_SUPPORT;
/** Called once with the server's public config (`i18n: { fr, es }`); anything but `true` stays OFF. */
export function setRollout(flags) { support = localeSupportFromFlags((k) => (k === "platform.i18n_fr" ? flags?.fr === true : k === "platform.i18n_es" ? flags?.es === true : false)); }
export const selectable = () => LOCALE_IDS.filter((id) => support[id]?.selectable === true);
export const autonym = (id) => localeDef(id).autonym;
export const dirOf = (id) => localeDef(id).dir;
export const isRtl = (id) => dirOf(id) === "rtl";
export const isLatin = (id) => localeDef(id).script === "Latn";

/** Saved device choice, then the URL (this view only, never persisted), then the browser, then the market default (Arabic is unchanged for Egypt; English was the previous page default). */
export function initialLang({ url, device, system } = {}) {
  const r = resolveLocale({ url, device, system, market: "en" }, undefined, support);
  return r.locale;
}
export function readDevice() { try { return localStorage.getItem(STORAGE_KEY); } catch { return null; } }
/** The only path that writes the preference: a person picked a language. */
export function choose(value) { const c = explicitLocaleChoice(value, undefined, support); if (!c.ok) return null; try { localStorage.setItem(STORAGE_KEY, c.locale); } catch { /* optional */ } return c.locale; }

/**
 * Intl tag for a language. Arabic and English keep what each surface showed before (`enTag`), French and Spanish use the contract; digits are Western
 * in every language (founder decision of 28 Nov 2026). Display only: money stays integer minor units everywhere.
 */
export function intl(id, enTag = "en-GB") { return id === "en" ? enTag : intlLocale(id); }
export function money(id, minor, currency = "EGP", enTag = "en-EG") {
  try { return new Intl.NumberFormat(intl(id, enTag), { style: "currency", currency }).format(Number(minor) / 100); } catch { return `${(Number(minor) / 100).toFixed(2)} ${currency}`; }
}
/** Legacy two-language value for a server that has not widened yet (contract wire rule: fr and es become en). */
export const legacy = (id) => (id === "ar" ? "ar" : "en");

/**
 * Catalogue lookup with the contract's fallback: the language, then English, then Arabic. Held (critical, not natively approved) keys are never served
 * in French or Spanish: they resolve to the approved source text, marked as degraded by the caller if it cares.
 */
export function buildCatalogue(id, base, extra, held) {
  if (id === "ar" || id === "en") return base[id];
  const out = { ...base.en };
  const heldSet = new Set(held);
  for (const [surface, kv] of Object.entries(extra)) for (const [k, v] of Object.entries(kv)) if (!heldSet.has(`${surface}.${k}`) && typeof v === "string" && v.trim()) out[k] = v;
  return out;
}
export { pickText, formatMinorUnits };

/** "Language" in each language (glossary term `language`), and the polite announcement of a choice (design rules section 5). */
const LANG_LABEL = { ar: "اللغة", en: "Language", fr: "Langue", es: "Idioma" };
const LANG_SELECTED = { ar: "تم اختيار العربية", en: "English selected", fr: "Français sélectionné", es: "Español seleccionado" };
export const langLabel = (id) => LANG_LABEL[id] ?? LANG_LABEL.en;
export function announceLanguage(id) {
  if (typeof document === "undefined") return;
  let live = document.getElementById("langlive");
  if (!live) { live = document.createElement("div"); live.id = "langlive"; live.setAttribute("role", "status"); live.setAttribute("aria-live", "polite"); Object.assign(live.style, { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }); document.body.append(live); }
  live.lang = id; live.textContent = LANG_SELECTED[id] ?? "";
}

/**
 * Accessible language menu (design rules section 5). With only Arabic and English selectable the button is the old one-click toggle (its text is the
 * autonym of the other language), so nothing changes while French and Spanish are OFF. With more, it opens a list of autonyms in the fixed order
 * with arrow, Home, End and Escape keys; no flags, each option carries its own lang and dir.
 */
export function mountLanguageMenu(trigger, { current, onChoose, label = () => "Language", announce = false }) {
  const lab = () => (typeof label === "function" ? label() : label);
  const render = () => {
    const ids = selectable(); const cur = current();
    trigger.dataset.langMenu = "1";
    if (ids.length <= 2) { const other = ids.find((i) => i !== cur) ?? "en"; trigger.textContent = autonym(other); trigger.lang = other; trigger.dir = dirOf(other); trigger.setAttribute("aria-haspopup", "false"); trigger.removeAttribute("aria-expanded"); return; }
    trigger.textContent = autonym(cur); trigger.lang = cur; trigger.dir = dirOf(cur); trigger.setAttribute("aria-haspopup", "true"); trigger.setAttribute("aria-expanded", "false"); trigger.setAttribute("aria-label", `${lab()}: ${autonym(cur)}`);
  };
  let list = null;
  const close = (refocus) => { if (!list) return; list.remove(); list = null; trigger.setAttribute("aria-expanded", "false"); if (refocus) trigger.focus(); };
  trigger.addEventListener("click", () => {
    const ids = selectable(); const cur = current();
    if (ids.length <= 2) { const to = ids.find((i) => i !== cur) ?? "en"; Promise.resolve(onChoose(to)).then(() => { render(); if (announce) announceLanguage(to); }); return; }
    if (list) return close(true);
    list = document.createElement("div"); list.setAttribute("role", "group"); list.setAttribute("aria-label", lab()); list.className = "langmenu";
    for (const id of ids) {
      const b = document.createElement("button"); b.type = "button"; b.lang = id; b.dir = dirOf(id); b.textContent = autonym(id); b.setAttribute("aria-pressed", String(id === cur)); if (id === cur) b.setAttribute("aria-current", "true");
      b.addEventListener("click", () => { close(true); if (id !== current()) { Promise.resolve(onChoose(id)).then(() => { render(); if (announce) announceLanguage(id); }); } });
      list.append(b);
    }
    list.addEventListener("keydown", (e) => {
      const bs = [...list.querySelectorAll("button")]; const i = bs.indexOf(document.activeElement);
      if (e.key === "Escape") { e.preventDefault(); close(true); } else if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); bs[(i + 1) % bs.length].focus(); } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); bs[(i - 1 + bs.length) % bs.length].focus(); } else if (e.key === "Home") { e.preventDefault(); bs[0].focus(); } else if (e.key === "End") { e.preventDefault(); bs[bs.length - 1].focus(); }
    });
    trigger.after(list); trigger.setAttribute("aria-expanded", "true"); list.querySelector("[aria-current]")?.focus();
  });
  render();
  return { render, close };
}

/** Language of a public page (verify, shared report, referrer): this view's `?lang=`, else the browser. Nothing is stored; fr and es only while their flag is ON. */
export async function pageLanguage() {
  try { const r = await fetch("/v1/auth/config", { signal: AbortSignal.timeout(2000) }); if (r.ok) setRollout((await r.json()).i18n); } catch { /* Arabic and English only */ }
  const sys = navigator.languages?.length ? [...navigator.languages] : [navigator.language].filter(Boolean);
  return resolveLocale({ url: new URLSearchParams(location.search).get("lang"), system: sys, market: "en" }, undefined, support).locale;
}
/** One surface of the French or Spanish catalogue over the English base; held keys stay English. */
export async function extraCatalogue(id, surface, baseEn) {
  const m = await import(`./i18n/catalog-${id}.js`); const up = id.toUpperCase();
  return buildCatalogue(id, { en: baseEn }, { [surface]: m[up][surface] ?? {} }, m[`HELD_${up}`]);
}
