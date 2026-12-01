import { route, app, render } from "../main.js";
import { h, mount, money, table, badge, empty, tabs, field, input, select, formDialog, toast, banner, dl, stateBadge, clear, uid, textarea, checkbox } from "../ui.js";
import { get, post, put, qs } from "../api.js";
import { t, digits } from "../i18n.js";
import { chartTab } from "./chart.js";
import { perioTab } from "./perio.js";
import { plansTab } from "./plans.js";
import { notesTab, filesTab, consentsTab, rxTab, specialtyTab } from "./records.js";
import { patientBilling } from "./billing.js";

export const profileFields = (p = {}) => [
  { name: "fullName", label: t("patient.fullName"), required: true, value: p.fullName ?? "" }, { name: "phone", label: t("patient.phone"), type: "tel", value: p.phone ?? "", hint: t("patient.phoneHint") },
  { name: "locale", label: t("patient.locale"), type: "select", options: [["ar", "العربية"], ["en", "English"]], value: p.locale ?? "ar" },
  { name: "messagingOptIn", label: t("patient.optIn"), type: "checkbox", value: p.messagingOptIn },
  { name: "allergies", label: t("patient.allergies"), type: "textarea", value: (p.allergies ?? []).join("\n"), hint: t("patient.onePerLine") }, { name: "conditions", label: t("patient.conditions"), type: "textarea", value: (p.conditions ?? []).join("\n") }, { name: "medications", label: t("patient.medications"), type: "textarea", value: (p.medications ?? []).join("\n") },
  { name: "pregnant", label: t("patient.pregnant"), type: "checkbox", value: p.pregnant }, { name: "anticoagulant", label: t("patient.anticoagulant"), type: "checkbox", value: p.anticoagulant },
];
const lines = (s) => s.split("\n").map((x) => x.trim()).filter(Boolean);
export const toProfile = (v) => ({ fullName: v.fullName, ...(v.phone ? { phone: v.phone } : {}), locale: v.locale, messagingOptIn: v.messagingOptIn, allergies: lines(v.allergies), conditions: lines(v.conditions), medications: lines(v.medications), pregnant: v.pregnant, anticoagulant: v.anticoagulant });

async function register() {
  const v = await formDialog({ title: t("patients.new"), submitLabel: t("patients.register"), wide: true, fields: [{ name: "patientRef", label: t("patient.ref"), required: true, hint: t("patient.refHint"), value: `P-${Date.now().toString(36).toUpperCase()}` }, { name: "dob", label: t("patient.dob"), type: "date", required: true }, ...profileFields()] });
  if (!v) return; try { await post("/v1/patients", { patientRef: v.patientRef, dob: v.dob, profile: toProfile(v) }); toast(t("saved"), "ok"); location.hash = `#/patients/${encodeURIComponent(v.patientRef)}`; } catch (e) { toast(e.friendly, "bad"); }
}

route("patients", async (main, [ref, tab]) => {
  if (ref === "new") { history.replaceState(null, "", "#/patients"); register(); }
  if (ref && ref !== "new") return patientPage(main, ref, tab ?? "overview");
  main.append(h("div", { class: "page-head" }, h("h1", {}, t("nav.patients")), app.can("dental.front_desk") && h("button", { class: "btn", onClick: register }, t("patients.new"))));
  const q = input({ type: "search", placeholder: t("patients.search"), "aria-label": t("patients.search") }); const host = h("div"); let timer;
  const load = () => mount(host, () => get(`/v1/patients${qs({ q: q.value })}`), (d) => table([{ label: t("patient.name"), render: (r) => h("a", { href: `#/patients/${encodeURIComponent(r.patientRef)}` }, r.fullName ?? r.patientRef) }, { label: t("patient.ref"), render: (r) => h("span", { class: "mono" }, r.patientRef) }, { label: t("patient.age"), render: (r) => digits(r.age) }, { label: t("patient.alerts"), render: (r) => r.alerts ? badge(`${t("alert.allergy")} ${digits(r.alerts)}`, "bad") : "" }], d.patients, { onRow: (r) => { location.hash = `#/patients/${encodeURIComponent(r.patientRef)}`; }, emptyNode: empty(t("patients.none"), t("patients.noneHint"), app.can("dental.front_desk") && h("button", { class: "btn", onClick: register }, t("patients.new")), "patients") }));
  q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 250); }); main.append(h("div", { class: "card stack" }, field(t("search"), q), host)); load();
});

const TABS = [["overview", "tab.overview"], ["chart", "tab.chart", "dental.view"], ["perio", "tab.perio"], ["plans", "tab.plans"], ["notes", "tab.notes"], ["files", "tab.files"], ["consents", "tab.consents"], ["rx", "tab.rx"], ["specialty", "tab.specialty"], ["billing", "tab.billing", "dental.billing.view"]];
async function patientPage(main, ref, tab) {
  const head = h("div"), body = h("div"); main.append(head, body);
  await mount(head, () => get(`/v1/patients/${encodeURIComponent(ref)}/summary`), async (s, reload) => {
    const p = s.patient; const al = p.alerts.length ? h("div", { class: "alerts", role: "group", "aria-label": t("patient.alerts") }, p.alerts.map((a) => badge(`${t(`alert.${a.kind.toLowerCase()}`)}: ${a.text}`, a.kind === "ALLERGY" || a.kind === "ANTICOAGULANT" ? "bad" : "warn"))) : null;
    const nav = tabs(TABS.filter((x) => !x[2] || app.can(x[2])).map(([k, l]) => [k, t(l)]), tab, (k) => { location.hash = `#/patients/${encodeURIComponent(ref)}/${k}`; });
    const ctx = { ref, summary: s, patient: p, reload: () => render() };
    setTimeout(() => panel(body, tab, ctx), 0);
    return h("div", { class: "stack", "data-pp": "1" }, h("div", { class: "page-head" }, h("div", {}, h("h1", {}, p.profile?.fullName ?? p.patientRef), h("div", { class: "muted small" }, `${p.patientRef} · ${digits(p.age)} ${t("patient.years")}`)), h("div", { class: "row noprint" }, h("a", { class: "btn ghost sm", href: "#/patients" }, t("back")), app.can("dental.front_desk") && h("button", { class: "btn ghost sm", onClick: async () => { const v = await formDialog({ title: t("patient.edit"), wide: true, fields: profileFields(p.profile) }); if (!v) return; try { await put(`/v1/patients/${encodeURIComponent(ref)}/profile`, { profile: toProfile(v), expectedRev: p.rev }); toast(t("saved"), "ok"); location.reload(); } catch (e) { toast(e.friendly, "bad"); } } }, t("edit")))), al, nav);
  });
}
async function panel(body, tab, ctx) {
  clear(body); const map = { overview: overview, chart: chartTab, perio: perioTab, plans: plansTab, notes: notesTab, files: filesTab, consents: consentsTab, rx: rxTab, specialty: specialtyTab, billing: patientBilling };
  const f = map[tab] ?? overview; body.append(h("div", { role: "tabpanel", "aria-labelledby": `tab-${tab}`, id: "panel" }, await mountPanel(f, ctx)));
}
async function mountPanel(f, ctx) { const host = h("div"); await mount(host, async () => null, async () => f(ctx)); return host; }

function overview({ summary: s, ref, patient: p }) {
  const w = (title, ...kids) => h("div", { class: "card" }, h("h2", {}, title), ...kids);
  return h("div", { class: "grid g2" },
    w(t("overview.next"), s.upcoming.length ? h("ul", {}, s.upcoming.map((a) => h("li", {}, `${new Date(a.start).toLocaleString()} · `, stateBadge(a.state)))) : h("p", { class: "muted" }, t("overview.noUpcoming")), app.can("dental.front_desk") && h("a", { class: "btn ghost sm", href: `#/schedule?patient=${encodeURIComponent(ref)}` }, t("schedule.book"))),
    w(t("overview.recalls"), s.recalls.length ? h("ul", {}, s.recalls.map((r) => h("li", {}, `${t(`recall.${r.kind}`)} · ${r.dueOn} `, stateBadge(r.state)))) : h("p", { class: "muted" }, t("overview.noRecalls"))),
    w(t("overview.records"), dl([[t("tab.chart"), s.latestExam ? `${t("version")} ${digits(s.latestExam.version)} · ${t(`state.${s.latestExam.status}`)}` : t("overview.noExam")], [t("tab.perio"), s.latestPerio ? `${t("version")} ${digits(s.latestPerio.version)} · ${t(`state.${s.latestPerio.status}`)}` : t("overview.noPerio")], [t("tab.plans"), s.plans.length ? s.plans.map((x) => t(`state.${x.state}`)).join(", ") : t("overview.noPlans")], [t("tab.files"), digits(s.counts.attachments)], [t("tab.notes"), digits(s.counts.notes)], [t("tab.consents"), digits(s.counts.consents)]])),
    app.can("dental.billing.view") && w(t("overview.balance"), h("p", { class: "stat" }, h("b", {}, money(s.balanceDueMinor)), h("span", {}, t("overview.balanceHint")))),
    p.profile?.notes && w(t("patient.notes"), h("p", {}, p.profile.notes)));
}
