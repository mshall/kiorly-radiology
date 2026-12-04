import { t, lang, setLang, applyI18n, initLang, setArabicDigits } from "./i18n.js";
import { h, $, clear, icon, toast, empty, errorState, skeleton, field, input, select } from "./ui.js";
import { api, get, post, session, claims, onAuthLost, tokenNow } from "./api.js";
import { indexCatalog } from "./odontogram.js";

export const app = { me: null, cat: null, can: () => false, flag: () => false, cfg: null, numbering: "FDI" };
const routes = {};
export const route = (name, loader) => { routes[name] = loader; };
const NAV = [
  ["today", "today", "dental.view"], ["patients", "patients", "dental.view"], ["schedule", "schedule", "dental.view"], ["recalls", "recalls", "dental.front_desk"],
  ["billing", "billing", "dental.billing.view"], ["lab", "lab", "dental.lab.manage"], ["sterilization", "steril", "dental.sterilization.manage"], ["reports", "reports", "dental.admin"], ["settings", "settings", "dental.admin"],
];

function theme() { /* light by default; dark only when the person chose it (theme.js applied it before paint) */ const saved = (() => { try { return localStorage.getItem("kd_theme"); } catch { return null; } })(); document.documentElement.dataset.theme = saved === "dark" ? "dark" : "light"; syncThemeBtn(); }
function syncThemeBtn() { const dark = document.documentElement.dataset.theme === "dark"; const b = document.getElementById("themeBtn"); if (b) { b.setAttribute("aria-pressed", String(dark)); b.setAttribute("aria-label", t(dark ? "theme.light" : "theme.dark")); } }
function toggleTheme() { const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = next; try { localStorage.setItem("kd_theme", next); } catch { /* storage blocked */ } syncThemeBtn(); }

async function bootstrap() {
  const me = await get("/v1/mobile/bootstrap"); app.me = me;
  app.can = (p) => me.permissions.includes(p); app.flag = (k) => !!me.flags[k];
  app.cat = indexCatalog(await get("/v1/catalog/localization"));
  try { app.cfg = (await get("/v1/config/effective")).config; app.numbering = app.cfg.numbering; window.__tz = app.cfg.timezone; setArabicDigits(app.cfg.arabicDigits); } catch { app.cfg = null; }
  $("#orgName").textContent = me.org.name;
}

function renderNav() {
  const nav = clear($("#nav")); const cur = location.hash.split("/")[1] || "today";
  for (const [id, ic, perm] of NAV) if (app.can(perm)) nav.append(h("a", { href: `#/${id}`, "aria-current": cur === id ? "page" : null, onClick: () => closeNav() }, icon(ic), h("span", {}, t(`nav.${id}`))));
  if (!app.me.entitlements.includes("dental.access") || !app.flag("dental.enabled")) nav.prepend(h("div", { class: "banner warn", role: "status" }, t("notEnabled")));
}
const closeNav = () => { $("#nav").classList.remove("open"); $("#menuBtn").setAttribute("aria-expanded", "false"); };

export async function render() {
  const main = $("#main"); const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const id = parts[0] ?? (claims()?.role === "KIORLY_ADMIN" ? "platform" : "today");
  if (claims()?.role !== "KIORLY_ADMIN") renderNav();
  const load = routes[id]; document.title = `${t(`nav.${id}`) === `nav.${id}` ? "" : `${t(`nav.${id}`)} · `}Kiorly Dental`;
  if (!load) return clear(main).append(empty(t("notFound"), null, h("a", { class: "btn", href: "#/today" }, t("nav.today"))));
  clear(main).append(skeleton());
  try { clear(main); await load(main, parts.slice(1)); } catch (e) { if (e?.status !== 401) clear(main).append(errorState(e, render)); }
  main.focus({ preventScroll: true });
}

async function showApp() {
  $("#login").hidden = true; $("#root").hidden = false;
  if (claims()?.role === "KIORLY_ADMIN") { $("#nav").replaceChildren(); $("#nav").hidden = true; $("#orgName").textContent = t("platform"); await import("./views/platform.js"); return render(); }
  $("#nav").hidden = false;
  await bootstrap();
  await Promise.all(["today", "patients", "schedule", "recalls", "billing", "lab", "sterilization", "reports", "settings"].map((v) => import(`./views/${v}.js`)));
  if (!location.hash) location.hash = "#/today"; await render();
}

async function showLogin() {
  $("#root").hidden = true; const box = clear($("#login")); box.hidden = false;
  let orgs = []; let dev = true; try { orgs = (await api("GET", "/v1/auth/dev-orgs")).orgs; } catch { dev = false; }
  const org = select(orgs.map((o) => [o.slug, o.name]), orgs[0]?.slug); const role = select([["dentist", t("role.dentist")], ["hygienist", t("role.hygienist")], ["assistant", t("role.assistant")], ["admin", t("role.admin")], ["frontdesk", t("role.frontdesk")], ["billing", t("role.billing")]]);
  const mark = $(".top .mark")?.cloneNode(true);
  const card = h("section", { class: "login-card", "aria-labelledby": "login-h" },
    h("div", { class: "brand" }, ...(mark ? [mark] : []), h("span", { class: "brand-text" }, h("b", {}, "Kiorly Dental"), h("small", {}, t("byKiorex")))),
    h("h1", { id: "login-h" }, t("login.title")), h("p", { class: "lead" }, t("login.lead")));
  card.append(h("button", { class: "btn block", disabled: true, "aria-describedby": "passport-note" }, t("login.passport")), h("p", { class: "hint", id: "passport-note" }, t("login.passportNote")));
  if (dev) card.append(h("div", { class: "login-divider" }, t("login.testTitle")), h("p", { class: "banner warn", role: "note" }, t("login.devOnly")),
    h("div", { class: "form" }, field(t("login.org"), org), field(t("login.role"), role),
      h("button", { class: "btn secondary block", onClick: async () => { try { const r = await api("POST", "/v1/auth/dev-login", { orgSlug: org.value, role: role.value }); session.set(r.token); location.reload(); } catch (e) { toast(e.friendly, "bad"); } } }, t("login.signIn"))));
  const lb = h("button", { class: "btn ghost sm", lang: lang() === "ar" ? "en" : "ar", onClick: () => { setLang(lang() === "ar" ? "en" : "ar"); applyI18n(); showLogin(); } }, lang() === "ar" ? "English" : "العربية");
  const tb = h("button", { class: "btn ghost sm", onClick: () => { toggleTheme(); } }, t("theme"));
  box.append(card, h("div", { class: "login-foot" }, h("span", {}, "© Kiorex"), h("div", { class: "row" }, tb, lb)));
}

theme(); initLang(); applyI18n();
$("#themeBtn").addEventListener("click", toggleTheme);
$("#langBtn").addEventListener("click", () => { setLang(lang() === "ar" ? "en" : "ar"); applyI18n(); $("#langBtn").textContent = lang() === "ar" ? "English" : "العربية"; $("#langBtn").lang = lang() === "ar" ? "en" : "ar"; if (!$("#root").hidden) { if (app.me) renderNav(); render(); } });
$("#langBtn").textContent = lang() === "ar" ? "English" : "العربية";
$("#outBtn").addEventListener("click", () => { session.set(null); location.hash = ""; location.reload(); });
$("#menuBtn").addEventListener("click", () => { const o = $("#nav").classList.toggle("open"); $("#menuBtn").setAttribute("aria-expanded", String(o)); });
window.addEventListener("hashchange", () => { if (!$("#root").hidden) render(); });
onAuthLost(() => { toast(t("sessionExpired"), "bad"); session.set(null); setTimeout(() => location.reload(), 1200); });
if (tokenNow()) showApp().catch((e) => { clear($("#main")).append(errorState(e, () => location.reload())); $("#root").hidden = false; }); else showLogin();
