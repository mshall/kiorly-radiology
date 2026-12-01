import { app } from "../main.js";
import { h, toast, empty, badge, stateBadge, confirmDialog, uid, dl, banner } from "../ui.js";
import { get, post, put } from "../api.js";
import { t, digits } from "../i18n.js";
import { toothLabel } from "../odontogram.js";

const SITES = ["DB", "B", "MB", "DL", "L", "ML"];
/**
 * Six-site periodontal chart as a keyboard-first grid: Enter moves to the next cell, a tooth saves when focus leaves its rows. Probing depth and recession in mm,
 * bleeding and plaque as checkboxes, mobility and furcation per tooth. Thresholds come from configuration. The software never assigns a stage or grade.
 */
export async function perioTab({ ref, summary, reload }) {
  const cat = app.cat;
  if (!summary.latestPerio) return empty(t("perio.none"), t("perio.noneHint"), app.can("dental.chart") && h("button", { class: "btn", onClick: () => startNew(ref, reload) }, t("perio.start")), "reports");
  let chart = await get(`/v1/perio/${summary.latestPerio.id}`); const draft = chart.status === "DRAFT" && app.can("dental.chart");
  const teeth = cat.teeth.filter((x) => !x.primary); const th = app.cfg?.perio ?? { pocketFlagMm: 4, deepPocketMm: 6 }; const status = h("div", { role: "status", "aria-live": "polite", class: "muted small" });
  const cur = (fdi) => chart.findings[String(fdi)]?.[0] ?? { sites: {} };
  const lab = (fdi) => toothLabel(cat, fdi, app.numbering);
  const num = (fdi, site, key) => { const m = cur(fdi).sites?.[site]; const v = h("input", { type: "number", min: key === "pdMm" ? "0" : "-10", max: "15", inputmode: "numeric", value: m?.[key] ?? "", disabled: !draft, "aria-label": `${lab(fdi)} ${site} ${t(key === "pdMm" ? "perio.pd" : "perio.rec")}`, "data-t": fdi, "data-k": `${site}.${key}`, onChange: () => saveTooth(fdi), onKeydown: next }); return v; };
  const box = (fdi, site, key) => h("input", { type: "checkbox", checked: !!cur(fdi).sites?.[site]?.[key], disabled: !draft, "aria-label": `${lab(fdi)} ${site} ${t(key === "bop" ? "perio.bop" : "perio.plaque")}`, "data-t": fdi, "data-k": `${site}.${key}`, onChange: () => saveTooth(fdi) });
  function next(e) { if (e.key !== "Enter") return; e.preventDefault(); const all = [...root.querySelectorAll("input:not([disabled])")]; all[all.indexOf(e.target) + 1]?.focus(); }
  const tr = (fdi, label, mk, cls) => h("tr", {}, h("th", { scope: "row" }, label), ...SITES.map((s) => h("td", { class: cls?.(fdi, s) ?? "" }, mk(fdi, s))));
  const shade = (fdi, s) => { const m = cur(fdi).sites?.[s]; return !m ? "" : m.pdMm >= th.deepPocketMm ? "deep" : m.pdMm >= th.pocketFlagMm ? "mid" : ""; };
  const rows = teeth.flatMap(({ fdi }) => [
    tr(fdi, `${lab(fdi)} · ${t("perio.pd")}`, (f, s) => num(f, s, "pdMm"), shade), tr(fdi, `${lab(fdi)} · ${t("perio.rec")}`, (f, s) => num(f, s, "recessionMm")),
    tr(fdi, `${lab(fdi)} · ${t("perio.bop")}`, (f, s) => box(f, s, "bop")), tr(fdi, `${lab(fdi)} · ${t("perio.plaque")}`, (f, s) => box(f, s, "plaque")),
    h("tr", {}, h("th", { scope: "row" }, `${lab(fdi)} · ${t("perio.mobility")}/${t("perio.furcation")}`), h("td", { colspan: "3" }, h("input", { type: "number", min: "0", max: "3", disabled: !draft, "aria-label": `${lab(fdi)} ${t("perio.mobility")}`, "data-t": fdi, "data-k": "mobility", value: cur(fdi).mobility ?? "", onChange: () => saveTooth(fdi), onKeydown: next })), h("td", { colspan: "3" }, cat.byFdi[fdi].furcation ? h("input", { type: "number", min: "0", max: "3", disabled: !draft, "aria-label": `${lab(fdi)} ${t("perio.furcation")}`, "data-t": fdi, "data-k": "furcation", value: cur(fdi).furcation ?? "", onChange: () => saveTooth(fdi), onKeydown: next }) : h("span", { class: "muted small" }, "—")))]);
  async function saveTooth(fdi) {
    const q = (k) => root.querySelector(`[data-t="${fdi}"][data-k="${k}"]`); const sites = {};
    for (const s of SITES) { const pd = q(`${s}.pdMm`).value; if (pd === "") continue; sites[s] = { pdMm: Number(pd), recessionMm: Number(q(`${s}.recessionMm`).value || 0), bop: q(`${s}.bop`).checked, plaque: q(`${s}.plaque`).checked }; }
    if (!Object.keys(sites).length) return; const m = q("mobility").value, f = q("furcation")?.value; const measures = { sites, ...(m !== "" ? { mobility: Number(m) } : {}), ...(f ? { furcation: Number(f) } : {}) };
    try { chart = await put(`/v1/perio/${chart.id}/teeth/${fdi}`, { measures, expectedRev: chart.rev }); status.textContent = `${t("saved")} · ${lab(fdi)}`; loadSummary(); } catch (e) { toast(e.friendly, "bad"); status.textContent = e.friendly; }
  }
  const summaryBox = h("div", { class: "card" });
  async function loadSummary() { const s = await get(`/v1/perio/${chart.id}/summary`); summaryBox.replaceChildren(h("h2", {}, t("perio.summary")), dl([[t("perio.sites"), digits(s.sitesMeasured)], [t("perio.bopPct"), `${digits(s.bopPercent)}%`], [t("perio.meanPd"), `${digits(s.meanPdMm)} mm`], [t("perio.meanCal"), `${digits(s.meanCalMm)} mm`], [t("perio.atPocket"), digits(s.sitesAtOrAbovePocket)], [t("perio.atDeep"), digits(s.sitesAtOrAboveDeep)]]), h("p", { class: "hint" }, t("perio.noStaging"))); }
  const root = h("div", { class: "stack" },
    h("div", { class: "row between" }, h("div", { class: "row" }, stateBadge(chart.status), badge(`${t("version")} ${digits(chart.version)}`), badge(`${t("perio.flag")} ≥ ${digits(th.pocketFlagMm)} mm`)),
      h("div", { class: "row noprint" }, chart.status === "DRAFT" && app.can("dental.sign") && h("button", { class: "btn", onClick: async () => { if (!(await confirmDialog({ title: t("chart.sign"), text: t("perio.signText"), confirmLabel: t("chart.sign") }))) return; try { await post(`/v1/perio/${chart.id}/sign`, { expectedRev: chart.rev }); reload(); } catch (e) { toast(e.friendly, "bad"); } } }, t("chart.sign")), chart.status === "SIGNED" && app.can("dental.chart") && h("button", { class: "btn ghost", onClick: () => startNew(ref, reload) }, t("perio.new")))),
    !draft && banner(t("chart.signedReadOnly")), status, h("div", { class: "perio", tabindex: "0", role: "region", "aria-label": t("perio.title") }, h("table", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, t("perio.tooth")), SITES.map((s) => h("th", { scope: "col" }, s)))), h("tbody", {}, rows))), summaryBox);
  loadSummary().catch(() => undefined); return root;
}
async function startNew(ref, reload) { try { await post("/v1/perio", { perioId: uid("perio"), patientRef: ref }); reload(); } catch (e) { toast(e.friendly, "bad"); } }
