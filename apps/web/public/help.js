// Guides workspace: the in-app step-by-step guides (KFB). Loaded on first open (dynamic import), so the initial page weight is unchanged.
// The guides are Docs/guides/radiology/*.md turned into guides/guides.json by `npm run build:guides` (scripts/build-guides.ts); the filter, search, link and
// bold-text rules are the pure model of @kiorly/ui-components 0.10.1 (guides/guide-model.js, generated from the package), and the markup and classes are the
// package's GuideViewer (`.kui-guides*`, guides/guides.css). No HTML is ever built from guide text: only text nodes, <strong> and in-app links.
import { guidesForPersonas, searchGuides, guideBlockFor, safeDeepLink, inlineSegments, isGuideUnreviewed, isRtlGuideLocale, toGuideLocale } from "./guides/guide-model.js";

/**
 * Personas a signed-in person may see, from their permission keys (the same keys the rest of the web checks). `null` = every guide (centre administrators),
 * `[]` = none. Radiologists read the clinician guides, technicians the technician ones, reception the front-desk ones, finance viewers the manager ones.
 */
export function personasFor(can) {
  if (can("radiology.admin")) return null;
  const clinician = can("radiology.sign") || can("radiology.report");
  const out = [];
  if (clinician) out.push("clinician");
  if (can("radiology.acquire") && !clinician) out.push("technician");
  if (can("radiology.register") && !can("radiology.acquire") && !clinician) out.push("frontdesk");
  if (can("radiology.finance.view")) out.push("manager");
  return out;
}

/** Hash of an in-app deep link (`/app/#rad` -> `rad`), only for links the package accepts. */
export const tabOfLink = (href) => { const h = safeDeepLink(href); return h && h.includes("#") ? h.slice(h.indexOf("#") + 1) : null; };

const LABELS = ["helpSearch", "helpShown", "helpDraft", "helpFallback", "helpNeedsFeature", "helpOpen", "helpAppliesWhen", "helpEmpty", "helpNone", "helpLoadFailed"];

export function initHelp({ tr, getLang, can, ensureMe, el, openTab }) {
  const root = document.getElementById("helpbody");
  let guides = null, failed = false, query = "";
  const ensureCss = () => { if (document.querySelector("link[data-guides-css]")) return; const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "guides/guides.css"; l.dataset.guidesCss = "1"; document.head.append(l); };
  const load = async () => {
    if (guides || failed) return;
    try { const r = await fetch("guides/guides.json"); if (!r.ok) throw new Error(String(r.status)); guides = (await r.json()).guides ?? []; } catch { failed = true; }
  };
  const visible = () => !document.getElementById("help")?.hidden;

  function render() {
    if (!root) return;
    const locale = toGuideLocale(getLang());
    const L = Object.fromEntries(LABELS.map((k) => [k, tr(k)]));
    const section = el("section", undefined, "kui-guides"); section.dataset.testid = "kui-guides";
    section.append(el("h2", tr("helpTab"), "kui-guides__title"));
    if (failed) { section.append(el("p", L.helpLoadFailed, "kui-guides__empty")); root.replaceChildren(section); return; }
    const mine = guidesForPersonas(guides ?? [], personasFor(can));
    section.append(el("p", tr("helpSubtitle"), "kui-guides__subtitle"));
    if (mine.length === 0) { section.append(el("p", L.helpNone, "kui-guides__empty")); root.replaceChildren(section); return; }
    const search = el("input", undefined, "kui-guides__search"); search.type = "search"; search.value = query; search.placeholder = L.helpSearch; search.setAttribute("aria-label", L.helpSearch); search.dataset.testid = "kui-guides-search";
    const count = el("p", undefined, "kui-guides__count"); count.setAttribute("role", "status");
    const empty = el("p", L.helpEmpty, "kui-guides__empty");
    const list = el("div", undefined, "kui-guides__list");
    const paint = () => {
      const shown = searchGuides(mine, query, locale);
      count.textContent = `${L.helpShown}: ${shown.length}`; empty.hidden = shown.length !== 0;
      list.replaceChildren(...shown.map((g) => item(g, locale, L)).filter(Boolean));
    };
    search.addEventListener("input", () => { query = search.value; paint(); });
    section.append(search, count, empty, list); paint();
    root.replaceChildren(section);
  }

  function item(g, locale, L) {
    const picked = guideBlockFor(g, locale); if (!picked) return null;
    const { block, usedLocale } = picked;
    const d = el("details", undefined, "kui-guides__item"); d.dataset.testid = `kui-guide-${g.guideId}`;
    d.append(el("summary", block.title, "kui-guides__summary"));
    const body = el("div", undefined, "kui-guides__body"); body.lang = usedLocale; body.dir = isRtlGuideLocale(usedLocale) ? "rtl" : "ltr";
    const badges = el("div", undefined, "kui-guides__badges");
    const badge = (kind, text) => { const b = el("span", text, "kui-guides__badge"); b.dataset.kind = kind; badges.append(b); };
    if (isGuideUnreviewed(block)) badge("draft", L.helpDraft);
    if (usedLocale !== locale) badge("fallback", L.helpFallback);
    if ((g.gates ?? []).length > 0) badge("gated", L.helpNeedsFeature);
    const steps = el("ol", undefined, "kui-guides__steps");
    for (const s of block.steps) {
      const li = document.createElement("li");
      for (const seg of inlineSegments(s.text)) li.append(seg.bold ? el("strong", seg.text) : document.createTextNode(seg.text));
      // step conditions (`s.when`) stay hidden: the Radiology guides carry none, and a raw permission or flag token is not readable copy (it needs a labels.conditions dictionary first)
      steps.append(li);
    }
    body.append(badges, steps);
    const href = safeDeepLink(g.deepLink);
    if (href) {
      const box = el("div", undefined, "kui-guides__link"); box.dataset.testid = `kui-guide-open-${g.guideId}`;
      const a = el("a", L.helpOpen); a.href = href;
      a.addEventListener("click", (e) => { const tab = tabOfLink(href); if (tab && document.querySelector(`[role=tab][data-tab="${tab}"]`)) { e.preventDefault(); openTab(tab); } });
      box.append(a); body.append(box);
    }
    d.append(body); return d;
  }

  document.addEventListener("kx-lang", () => { if (guides && visible()) render(); });
  return {
    /** Called each time the Guides workspace opens: makes sure the signed-in person's permissions are known, then draws. */
    async refresh() { ensureCss(); if (!can("radiology.view")) await ensureMe?.(); await load(); render(); },
  };
}
