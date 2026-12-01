import { app } from "../main.js";
import { h, field, select, input, textarea, toast, banner, badge, empty, confirmDialog, formDialog, stateBadge, uid, clear, dl } from "../ui.js";
import { get, post, put } from "../api.js";
import { t, lang, digits } from "../i18n.js";
import { Odontogram, legend, toothLabel, toothName, summarise } from "../odontogram.js";

const NEEDS_MATERIAL = ["RESTORATION", "CROWN"];
/** The charting workflow: start an examination, chart teeth on the interactive odontogram, sign, amend with a reason, compare versions. */
export async function chartTab({ ref, reload }) {
  const cat = app.cat; const { exams } = await get(`/v1/patients/${encodeURIComponent(ref)}/exams`);
  const root = h("div", { class: "stack" }); const last = exams.at(-1);
  if (!last) {
    root.append(empty(t("chart.none"), t("chart.noneHint"), app.can("dental.chart") && h("button", { class: "btn", onClick: () => startExam(ref, null, reload) }, t("chart.start")), "patients")); return root;
  }
  let exam = last, numbering = app.numbering, selected = null; const surfaces = new Set(); const draft = last.status === "DRAFT"; const canEdit = draft && app.can("dental.chart");
  const odo = Odontogram({ cat, dentition: exam.dentition ?? "PERMANENT", numbering, findings: exam.findings, readOnly: !canEdit, onTooth: (f) => { selected = f; surfaces.clear(); sync(); }, onSurface: (f, s) => { if (selected !== f) { selected = f; surfaces.clear(); } surfaces.has(s) ? surfaces.delete(s) : surfaces.add(s); sync(); } });
  const side = h("div", { class: "card stack", "aria-live": "polite" });
  const numSeg = h("div", { class: "seg", role: "group", "aria-label": t("chart.numbering") }, ["FDI", "UNIVERSAL", "PALMER"].map((n) => h("button", { "aria-pressed": String(n === numbering), onClick: (e) => { numbering = n; app.numbering = n; [...e.target.parentNode.children].forEach((b) => b.setAttribute("aria-pressed", String(b === e.target))); sync(); } }, t(`num.${n}`))));
  const bar = h("div", { class: "row between noprint" }, h("div", { class: "row" }, stateBadge(exam.status), badge(`${t("version")} ${digits(exam.version)}`), badge(t(`dent.${exam.dentition ?? "PERMANENT"}`))), h("div", { class: "row" }, numSeg,
    draft && app.can("dental.sign") && h("button", { class: "btn", onClick: sign }, t("chart.sign")), !draft && app.can("dental.chart") && h("button", { class: "btn ghost", onClick: () => startExam(ref, exam, reload) }, t("chart.newExam")), !draft && app.can("dental.sign") && h("button", { class: "btn ghost", onClick: amend }, t("chart.amend")), exams.length > 1 && h("button", { class: "btn ghost", onClick: compare }, t("chart.compare"))));
  function sync() { odo.set({ numbering, findings: exam.findings, selected, surfaces: [...surfaces] }); clear(side).append(...panel()); }
  async function sign() { const ok = await confirmDialog({ title: t("chart.sign"), text: t("chart.signText"), confirmLabel: t("chart.sign") }); if (!ok) return; try { await post(`/v1/exams/${exam.id}/sign`, { expectedRev: exam.rev }); toast(t("chart.signed"), "ok"); reload(); } catch (e) { toast(e.friendly, "bad"); } }
  async function amend() { const r = await confirmDialog({ title: t("chart.amend"), text: t("chart.amendText"), needReason: true, confirmLabel: t("chart.amend") }); if (!r) return; try { await post(`/v1/exams/${exam.id}/amend`, { reason: r.reason, newExamId: uid("exam") }); toast(t("saved"), "ok"); reload(); } catch (e) { toast(e.friendly, "bad"); } }
  async function compare() {
    const prev = exams.at(-2); try { const c = await get(`/v1/exams/${prev.id}/compare/${exam.id}`); await formDialog({ title: t("chart.compare"), submitLabel: t("close"), intro: `${t("version")} ${digits(c.fromVersion)} → ${digits(c.toVersion)}`, fields: [], wide: false }); } catch (e) { toast(e.friendly, "bad"); return; }
  }
  async function saveTooth(fdi, findings) {
    try { exam = await put(`/v1/exams/${exam.id}/teeth/${fdi}`, { findings, expectedRev: exam.rev }); toast(t("saved"), "ok"); sync(); } catch (e) { toast(e.code === "VERSION_CONFLICT" ? t("err.VERSION_CONFLICT") : e.friendly, "bad"); if (e.code === "VERSION_CONFLICT") reload(); }
  }
  function panel() {
    if (!selected) return [h("h2", {}, t("chart.pick")), h("p", { class: "muted" }, t("chart.pickHint")), legend(cat)];
    const info = cat.byFdi[selected]; const fs = exam.findings[String(selected)] ?? [];
    const cond = select([...cat.surfaceConditions, ...cat.toothConditions].map((c) => [c, cat.conditions[c][lang()]]), "CARIES"); const mat = select(cat.materials.map((m) => [m, t(`mat.${m}`)]), "COMPOSITE"); const note = input({ maxlength: "500", placeholder: t("chart.notePlaceholder") });
    const surfBox = h("div", { class: "chips", role: "group", "aria-label": t("chart.surfaces") }, info.surfaces.map((s) => h("button", { class: "chip", "aria-pressed": String(surfaces.has(s)), disabled: !canEdit, onClick: () => { surfaces.has(s) ? surfaces.delete(s) : surfaces.add(s); sync(); } }, `${s} · ${cat.surfaces[s][lang()]}`)));
    const add = () => {
      const c = cond.value; const isSurf = cat.surfaceConditions.includes(c); const f = { condition: c }; if (isSurf) { if (!surfaces.size) { toast(t("chart.needSurface"), "bad"); return; } f.surfaces = info.surfaces.filter((s) => surfaces.has(s)); } if (NEEDS_MATERIAL.includes(c)) f.material = mat.value; if (note.value.trim()) f.note = note.value.trim();
      surfaces.clear(); saveTooth(selected, [...fs, f]);
    };
    return [h("h2", {}, `${toothLabel(cat, selected, numbering)}`), h("p", { class: "muted small" }, toothName(cat, selected)),
      fs.length ? h("ul", { class: "stack" }, fs.map((f, i) => h("li", { class: "row between" }, h("span", {}, summarise(cat, selected, [f]), f.material ? ` · ${t(`mat.${f.material}`)}` : "", f.note ? ` — ${f.note}` : ""), canEdit && h("button", { class: "btn ghost sm", "aria-label": `${t("remove")} ${cat.conditions[f.condition][lang()]}`, onClick: () => saveTooth(selected, fs.filter((_, j) => j !== i)) }, t("remove"))))) : h("p", { class: "muted" }, t("chart.healthy")),
      canEdit ? h("div", { class: "stack" }, h("h3", {}, t("chart.addFinding")), field(t("chart.condition"), cond), cat.surfaceConditions.length && field(t("chart.surfaces"), surfBox, { hint: t("chart.surfacesHint") }), field(t("chart.material"), mat), field(t("note"), note), h("button", { class: "btn", onClick: add }, t("chart.add")), fs.length > 0 && h("button", { class: "btn ghost", onClick: () => saveTooth(selected, []) }, t("chart.clearTooth"))) : banner(draft ? t("err.FORBIDDEN") : t("chart.signedReadOnly"), "info")];
  }
  root.append(bar, h("div", { class: "odo-wrap" }, h("div", {}, odo.el, legend(cat)), side)); sync(); return root;
}
async function startExam(ref, prev, reload) {
  const v = await formDialog({ title: t("chart.start"), submitLabel: t("chart.start"), fields: [{ name: "dentition", label: t("chart.dentition"), type: "select", options: [["PERMANENT", t("dent.PERMANENT")], ["MIXED", t("dent.MIXED")], ["PRIMARY", t("dent.PRIMARY")]], value: prev?.dentition ?? "PERMANENT" }] });
  if (!v) return; try { await post("/v1/exams", { examId: uid("exam"), patientRef: ref, dentition: v.dentition }); reload(); } catch (e) { toast(e.friendly, "bad"); }
}
