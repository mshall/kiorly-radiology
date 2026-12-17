// The licensed Twinlit overview over this centre's own figures (GET /v1/kpis/daily and the open critical findings). Present only where the deployed site
// carries the package: otherwise nothing is added and the overview is exactly as it was. Real figures only (live: false); slots without data are hidden.
import { loadPremium } from "./premium-loader.js";

const EN = {
  note: "Figures from this centre's own records, as of the last refresh.", label: "Radiology overview", examsPerDay: "Exams per day", vsPrevious: "vs the previous {n} days", previousDays: "Previous {n} days",
  today: "Today", yesterday: "Yesterday", attention: "Needs attention", open: "open", attentionLine: "Critical findings not yet acknowledged", byModality: "Exams by modality", exams: "exams",
  widget: "Widget", range: "Range", chart: "chart", edit: "Edit", done: "Done", remove: "Remove",
};
const AR = {
  note: "أرقام من سجلات هذا المركز نفسه حتى آخر تحديث.", label: "نظرة عامة على الأشعة", examsPerDay: "الفحوص يوميًا", vsPrevious: "مقارنة بالأيام الـ{n} السابقة", previousDays: "الأيام الـ{n} السابقة",
  today: "اليوم", yesterday: "أمس", attention: "يحتاج انتباهك", open: "مفتوح", attentionLine: "نتائج حرجة لم يُقرّ بها بعد", byModality: "الفحوص حسب الجهاز", exams: "فحوص",
  widget: "عنصر", range: "المدى", chart: "رسم", edit: "تعديل", done: "تم", remove: "إزالة",
};
const EMPTY = { title: "", badge: "", items: [] };

/** Options for the dashboard from real figures. Exported for the node test. */
export function twinlitOptions(daily, openCritical, lang, scheme = "light") {
  const s = ({ en: EN, ar: AR })[lang] ?? EN, t = (k, v) => s[k].replace(/\{n\}/g, v?.n ?? "");
  const nf = ({ en: "en-US", ar: "ar-EG", fr: "fr-FR", es: "es-ES" })[lang] ?? "en-US", n = (v) => Number(v).toLocaleString(nf);
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const total = sum(daily.exams), before = sum(daily.previous);
  const day = new Intl.DateTimeFormat(nf, { day: "numeric", month: "short", timeZone: "UTC" });
  const labels = daily.labels.map((d) => day.format(new Date(`${d}T00:00:00Z`)));
  const delta = before > 0 ? `${total >= before ? "+" : "−"}${Math.round((Math.abs(total - before) / before) * 100)}%` : "–";
  const kpi = { title: t("examsPerDay"), value: total, locale: nf, decimals: 0, delta, good: total >= before, note: t("vsPrevious", { n: daily.days }), series: daily.exams, compare: daily.previous,
    compareLabel: t("previousDays", { n: daily.days }), labels, breakdown: [[t("today"), n(daily.exams.at(-1) ?? 0), "blue"], [t("yesterday"), n(daily.exams.at(-2) ?? 0), "violet"]] };
  const alert = { title: t("attention"), big: String(openCritical), unit: t("open"), line: t("attentionLine"), action: "" };
  const feed = { title: t("byModality"), items: daily.byModality.slice(0, 5).map((m) => ({ icon: "ClipboardList", color: "t1", title: m.modality, sub: t("exams"), time: n(m.exams) })) };
  const both = (x) => ({ work: x, life: x });
  return {
    note: t("note"), label: t("label"), live: false, single: true, side: "life", scheme, hide: ["night", "rings", "range", "sleep", "insight"], accent: { life: "#0E7490", work: "#0E7490" },
    ui: { work: t("label"), life: t("label"), side: t("label"), edit: t("edit"), done: t("done"), widget: t("widget"), remove: t("remove"), range: t("range"), chart: t("chart") },
    data: {
      greeting: both({ title: t("label"), sub: t("note") }), kpi: both(kpi), alert: both(alert), feed: both(feed),
      // the dashboard expects every slot's data; these are hidden and never shown
      gauge: both({ title: "", value: 0, label: "", action: "", stats: [], status: [] }), insight: both({ title: "", parts: [] }),
      rings: both(EMPTY), range: both({ title: "", value: 0, unit: "", min: 0, max: 1, decimals: 0, note: "" }),
      sleep: { title: "", bed: 0, score: 0, stages: [{ k: "", tone: "t1" }, { k: "", tone: "t1" }, { k: "", tone: "t1" }, { k: "", tone: "t1" }], segs: [[0, 0, 1]] },
    },
  };
}

let handle = null, seq = 0;
/** Mounts (or re-mounts) the overview into `host`; leaves it empty when the package is absent or the figures cannot be read. */
export async function mountTwinlit(host, { api, lang, openCritical }) {
  const run = ++seq;
  let daily; try { daily = await api("GET", "/v1/kpis/daily?days=14"); } catch { return; }
  const mod = await loadPremium("twinlit");
  if (!mod || run !== seq) return;
  handle?.dispose(); handle = null;
  const scheme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  handle = mod.mount(host, twinlitOptions(daily, openCritical, lang, scheme));
}
