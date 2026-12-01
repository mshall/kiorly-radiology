import { route, app } from "../main.js";
import { h, mount, field, input, money, dl, empty } from "../ui.js";
import { get, qs } from "../api.js";
import { t, digits } from "../i18n.js";

const rate = (r) => (r.rate === null ? "—" : `${digits(r.rate)}%`);
route("reports", async (main) => {
  const from = input({ type: "date", value: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10) }), to = input({ type: "date", value: new Date().toISOString().slice(0, 10) }); const host = h("div");
  main.append(h("div", { class: "page-head" }, h("h1", {}, t("nav.reports")), h("div", { class: "row noprint" }, field(t("from"), from), field(t("to"), to), h("button", { class: "btn", onClick: load }, t("reports.run")))), h("p", { class: "muted" }, t("reports.hint")), host);
  const kpi = (label, r) => h("div", { class: "stat" }, h("b", {}, rate(r)), h("span", {}, `${label} · ${digits(r.numerator)}/${digits(r.denominator)}`));
  function load() { return mount(host, () => get(`/v1/reports${qs({ from: `${from.value}T00:00:00Z`, to: `${to.value}T23:59:59Z` })}`), (r) => h("div", { class: "stack" }, h("div", { class: "grid g3" }, kpi(t("reports.acceptance"), r.planAcceptance), kpi(t("reports.completion"), r.planCompletion), kpi(t("reports.noShow"), r.noShow), kpi(t("reports.utilisation"), r.chairUtilisation), kpi(t("reports.remake"), r.labRemakeRate), kpi(t("reports.sterRelease"), r.sterilizationReleaseRate)),
    h("div", { class: "grid g2" }, h("div", { class: "card" }, h("h2", {}, t("reports.revenue")), dl([[t("reports.invoiced"), money(r.revenue.invoicedMinor, r.revenue.currency)], [t("reports.collected"), money(r.revenue.collectedMinor, r.revenue.currency)]])), h("div", { class: "card" }, h("h2", {}, t("reports.visits")), dl([[t("reports.total"), digits(r.appointments.total ?? 0)], [t("reports.done"), digits(r.appointments.done ?? 0)], [t("reports.cancelled"), digits(r.appointments.cancelled ?? 0)], [t("reports.labOverdue"), digits(r.labOverdue)]]))))); }
  load();
});
