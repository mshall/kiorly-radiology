import { intl } from "./locale.js";
// Day schedule (read only) and report layouts (empty section headings only). Presentation only: the API decides what each person may see.
const LAYOUTS = {
  tplNone: [],
  tplGeneral: ["tplTechnique", "tplComparison", "tplFindings", "tplImpression"],
  tplChest: ["tplTechnique", "tplComparison", "tplFindings", "tplImpression"],
  tplMsk: ["tplRegion", "tplTechnique", "tplComparison", "tplFindings", "tplImpression"],
  tplAbd: ["tplTechnique", "tplComparison", "tplFindings", "tplImpression"],
  tplNeuro: ["tplRegion", "tplTechnique", "tplComparison", "tplFindings", "tplImpression"],
};
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export function initSchedule({ api, tr, errText, el, $, getLang }) {
  const form = $("#schedform"), status = $("#schedstatus"), out = $("#schedout");
  form.elements.date.value = today();
  let rows = null;
  const fmt = (v) => new Intl.DateTimeFormat(intl(getLang(), "en-GB"), { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }).format(new Date(v));
  function render() {
    out.replaceChildren(); if (!rows) return;
    if (!rows.length) { status.textContent = tr("schedNone"); return; }
    status.textContent = `${tr("schedLoaded")} ${form.elements.date.value}`;
    const byEq = new Map(); for (const r of rows) { const k = r.equipment_id; if (!byEq.has(k)) byEq.set(k, { name: r.equipment_name, items: [] }); byEq.get(k).items.push(r); }
    for (const { name, items } of byEq.values()) {
      out.append(el("h3", name));
      const t = el("table", undefined, "grid"), head = el("tr");
      for (const k of ["schedTime", "schedModality", "schedState"]) { const th = el("th", tr(k)); th.scope = "col"; head.append(th); }
      const thead = el("thead"); thead.append(head); t.append(thead);
      const tb = el("tbody");
      for (const r of items) { const row = el("tr"); const time = el("td", `${fmt(r.starts_at)} - ${fmt(r.ends_at)}`, "mono"); row.append(time, el("td", r.modality), el("td", r.state.replace(/_/g, " ").toLowerCase())); tb.append(row); }
      t.append(tb); out.append(t);
    }
  }
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); status.textContent = ""; const date = form.elements.date.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { status.textContent = tr("schedBad"); return; }
    try { rows = await api("GET", `/v1/schedule?date=${encodeURIComponent(date)}`); render(); } catch (err) { rows = null; out.replaceChildren(); status.textContent = errText(err); }
  });
  document.addEventListener("kx-lang", render);

  const sel = $("#tplselect"), area = $("#rad [name=content]");
  const fill = () => { const keep = sel.value; sel.replaceChildren(); for (const k of Object.keys(LAYOUTS)) { const o = el("option", tr(k)); o.value = k; sel.append(o); } sel.value = keep || "tplNone"; };
  fill(); document.addEventListener("kx-lang", fill);
  sel.addEventListener("change", () => {
    const heads = LAYOUTS[sel.value] ?? []; if (!heads.length) return;
    if (area.value.trim() && !confirm(tr("tplReplace"))) { sel.value = "tplNone"; return; }
    area.value = heads.map((h) => `${tr(h)}:\n\n`).join(""); area.focus();
  });
}
