import { route, app } from "../main.js";
import { h, mount, table, badge, empty, stateBadge, money, tOnly, banner, icon } from "../ui.js";
import { get } from "../api.js";
import { t } from "../i18n.js";

route("today", async (main) => {
  main.append(h("div", { class: "page-head" }, h("h1", {}, t("today.title")), h("div", { class: "row noprint" }, app.can("dental.front_desk") && h("a", { class: "btn", href: "#/patients/new" }, t("patients.new")), h("a", { class: "btn ghost", href: "#/schedule" }, t("nav.schedule")))));
  const host = h("div", { class: "stack" }); main.append(host);
  await mount(host, async () => { const [d, ap] = await Promise.all([get("/v1/dashboard"), get(`/v1/appointments?from=${new Date().toISOString().slice(0, 10)}T00:00:00Z&to=${new Date(Date.now() + 86400000).toISOString().slice(0, 10)}T00:00:00Z`)]); return { d, ap: ap.appointments }; }, ({ d, ap }) => {
    const stat = (n, label, alert) => h("div", { class: `stat${alert ? " alert" : ""}` }, h("b", {}, n), h("span", {}, label));
    const warn = [];
    if (d.sterilization.recalled) warn.push(banner(t("today.recalled", { n: d.sterilization.recalled }), "bad", h("a", { href: "#/sterilization" }, t("open"))));
    if (d.sterilization.quarantined) warn.push(banner(t("today.quarantined", { n: d.sterilization.quarantined }), "warn", h("a", { href: "#/sterilization" }, t("open"))));
    return h("div", { class: "stack" }, ...warn,
      h("div", { class: "grid g4" }, stat(d.appointments.total ?? 0, t("today.visits")), stat(d.appointments.waiting ?? 0, t("today.waiting")), stat(d.appointments.in_chair ?? 0, t("today.inChair")), stat(d.appointments.done ?? 0, t("today.done")),
        stat(d.recalls.overdue, t("today.recallsOverdue"), d.recalls.overdue > 0), stat(d.plansWaiting, t("today.plansWaiting")), stat(d.lab.overdue, t("today.labOverdue"), d.lab.overdue > 0), app.can("dental.billing.view") && stat(money(d.billing.outstandingMinor), t("today.outstanding"))),
      h("div", { class: "card" }, h("h2", {}, t("today.schedule")),
        table([{ label: t("time"), render: (a) => tOnly(a.appointment.start) }, { label: t("patient"), render: (a) => h("a", { href: `#/patients/${a.appointment.patientRef}` }, a.patientName) }, { label: t("reason"), render: (a) => a.appointment.reason }, { label: t("status"), render: (a) => stateBadge(a.appointment.state.state) }], ap, { emptyNode: empty(t("today.noVisits"), t("today.noVisitsHint"), app.can("dental.front_desk") && h("a", { class: "btn", href: "#/schedule" }, t("schedule.book")), "schedule") })));
  });
});
