import { ROWS } from "./dict.js";

const EN = {}, AR = {}; for (const [k, en, ar] of ROWS) { EN[k] = en; AR[k] = ar; }
let L = "en"; let arabicDigits = false; const DIG = "٠١٢٣٤٥٦٧٨٩";
export const lang = () => L;
export function initLang() { let v = null; try { v = localStorage.getItem("kd_lang"); } catch { /* optional */ } L = v ?? (navigator.language?.startsWith("ar") ? "ar" : "en"); }
export function setLang(l) { L = l; try { localStorage.setItem("kd_lang", l); } catch { /* optional */ } }
/** Key lookup with {placeholders}; a missing key shows the key itself so a gap is visible, never a blank. */
export function t(key, params) { let s = (L === "ar" ? AR : EN)[key] ?? EN[key] ?? key; if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll(`{${k}}`, digits(v)); return s; }
/** Western digits (0-9) everywhere by default, as in the staff app (founder decision, 28 Nov 2026). The clinic can switch Arabic-Indic digits on in Settings. */
export const intlLocale = () => (L === "ar" ? (arabicDigits ? "ar-EG" : "ar-EG-u-nu-latn") : "en-GB");
export const setArabicDigits = (v) => { arabicDigits = !!v; };
export const digits = (v) => (L === "ar" && arabicDigits ? String(v).replace(/[0-9]/g, (d) => DIG[Number(d)]) : String(v));
export function applyI18n() { document.documentElement.lang = L; document.documentElement.dir = L === "ar" ? "rtl" : "ltr"; for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n); document.querySelector("#themeBtn")?.setAttribute("aria-label", t("theme") === "theme" ? "Theme" : t("theme")); }
export const dictionary = { EN, AR };
