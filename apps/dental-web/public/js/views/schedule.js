import { route, app } from "../main.js";
import { h, mount, field, input, select, formDialog, modal, toast, stateBadge, empty, banner, uid, tOnly, dOnly, clear, confirmDialog, badge } from "../ui.js";
import { get, post } from "../api.js";
import { t, digits } from "../i18n.js";

const today = () => new Date().toISOString().slice(0, 10);
const NEXT = { BOOKED: [["confirm", "ap.confirm"], ["check_in", "ap.checkIn"]], CONFIRMED: [["check_in", "ap.checkIn"]], CHECKED_IN: [["seat", "ap.seat"]], IN_CHAIR: [["complete", "ap.complete"]] };

route("schedule", async (main) => {
  const params = new URLSearchParams(location.hash.split("?")[1] ?? ""); let date = params.get("date") ?? today(); const patient = params.get("patient");
  const dateIn = input({ type: "date", value: date, "aria-label": t("date") }); const host = h("div");
  main.append(h("div", { class: "page-head" }, h("h1", {}, t("nav.schedule")), h("div", { class: "row noprint" }, h("div", { class: "datestep" }, h("button", { class: "btn ghost", "aria-label": t("prev"), onClick: () => step(-1) }, h("span", { class: "dirflip", "aria-hidden": "true" }, "‹")), dateIn, h("button", { class: "btn ghost", "aria-label": t("next"), onClick: () => step(1) }, h("span", { class: "dirflip", "aria-hidden": "true" }, "›"))), h("button", { class: "btn ghost", onClick: () => { dateIn.value = today(); load(); } }, t("today.title")), app.can("dental.front_desk") && h("button", { class: "btn", onClick: () => book() }, t("schedule.book")))), host);
  const step = (d) => { const x = new Date(dateIn.value); x.setUTCDate(x.getUTCDate() + d); dateIn.value = x.toISOString().slice(0, 10); load(); };
  dateIn.addEventListener("change", load);
  async function load() {
    date = dateIn.value; const from = `${date}T00:00:00Z`, to = new Date(Date.parse(from) + 86_400_000).toISOString();
    await mount(host, async () => { const [c, a] = await Promise.all([get("/v1/chairs"), get(`/v1/appointments?from=${from}&to=${to}`)]); return { chairs: c.chairs, appts: a.appointments }; }, ({ chairs, appts }) => {
      if (!chairs.length) return empty(t("schedule.noChairs"), t("schedule.noChairsHint"), app.can("dental.admin") && h("a", { class: "btn", href: "#/settings/chairs" }, t("settings.chairs")), "schedule");
      return h("div", { class: "sched" }, chairs.map((ch) => { const mine = appts.filter((a) => a.appointment.chairId === ch.id);
        return h("section", { class: "col", "aria-label": ch.label }, h("h2", {}, ch.label, " ", ch.status !== "ACTIVE" && badge(t(`state.${ch.status}`), "warn")), ...(mine.length ? mine.map((a) => h("button", { class: `slot s-${a.appointment.state.state}`, onClick: () => detail(a) }, h("b", {}, `${tOnly(a.appointment.start)} – ${tOnly(a.appointment.end)}`), h("span", {}, a.patientName), h("div", { class: "small" }, a.appointment.reason), stateBadge(a.appointment.state.state))) : [h("p", { class: "muted small", style: null }, t("schedule.free"))]),
          app.can("dental.front_desk") && h("div", { class: "noprint" }, h("button", { class: "free", onClick: () => book(ch.id) }, `+ ${t("schedule.book")}`))); }));
    });
  }
  async function book(chairId) {
    const { chairs } = await get("/v1/chairs"); const patients = (await get("/v1/patients")).patients;
    const pt = select(patients.map((p) => [p.patientRef, `${p.fullName ?? p.patientRef} (${p.patientRef})`]), patient ?? patients[0]?.patientRef); const ch = select(chairs.filter((c) => c.status === "ACTIVE").map((c) => [c.id, c.label]), chairId); const dur = select([["15", "15"], ["30", "30"], ["45", "45"], ["60", "60"], ["90", "90"], ["120", "120"]], "30");
    const dentist = input({ value: app.me.user.id, "aria-label": t("schedule.dentist") }); const reason = input({ value: t("schedule.defaultReason") }); const day = input({ type: "date", value: dateIn.value }); const slots = h("div", { class: "row", "aria-live": "polite" }); let chosen = null;
    const loadSlots = async () => { clear(slots); chosen = null; if (!ch.value) return; try { const s = await get(`/v1/chairs/${ch.value}/free-slots?date=${day.value}&minutes=${dur.value}`); slots.append(...(s.slots.length ? s.slots.map((x) => h("button", { class: "free", type: "button", "aria-pressed": "false", onClick: (e) => { chosen = x; [...slots.children].forEach((b) => b.setAttribute("aria-pressed", String(b === e.target))); } }, tOnly(x.start))) : [h("span", { class: "muted" }, t("schedule.noSlots"))])); } catch (e) { slots.append(banner(e.friendly, "bad")); } };
    for (const el of [ch, dur, day]) el.addEventListener("change", loadSlots); loadSlots();
    modal({ title: t("schedule.book"), body: h("div", { class: "form cols" }, field(t("patient"), pt), field(t("schedule.chair"), ch), field(t("date"), day), field(t("schedule.minutes"), dur), field(t("schedule.dentist"), dentist), field(t("reason"), reason), h("div", { style: null }, h("label", {}, t("schedule.pickTime")), slots)),
      actions: (close) => [h("button", { class: "btn ghost", onClick: () => close() }, t("cancel")), h("button", { class: "btn", onClick: async () => { if (!chosen) { toast(t("schedule.pickTime"), "bad"); return; } try { await post("/v1/appointments", { appointmentId: uid("appt"), patientRef: pt.value, chairId: ch.value, dentistId: dentist.value.trim(), reason: reason.value, start: chosen.start, end: chosen.end }); toast(t("saved"), "ok"); close(); load(); } catch (e) { toast(e.friendly, "bad"); loadSlots(); } } }, t("schedule.book"))] });
  }
  function detail(a) {
    const x = a.appointment; const acts = NEXT[x.state.state] ?? [];
    modal({ title: `${a.patientName} · ${tOnly(x.start)}`, body: h("div", { class: "stack" }, h("div", { class: "row" }, stateBadge(x.state.state), h("a", { href: `#/patients/${encodeURIComponent(x.patientRef)}` }, t("patients.open"))), h("p", {}, x.reason)),
      actions: (close) => [h("button", { class: "btn ghost", onClick: () => close() }, t("close")),
        ...(app.can("dental.front_desk") || app.can("dental.assist") || app.can("dental.plan") ? [
          ...acts.filter(([e]) => e !== "complete" || app.can("dental.plan") || app.can("dental.treat")).map(([e, l]) => h("button", { class: "btn", onClick: async () => { try { await post(`/v1/appointments/${x.id}/events/${e}`, { expectedRev: a.rev }); close(); load(); } catch (er) { toast(er.friendly, "bad"); } } }, t(l))),
          ["BOOKED", "CONFIRMED"].includes(x.state.state) && h("button", { class: "btn ghost", onClick: async () => { const v = await formDialog({ title: t("ap.reschedule"), fields: [{ name: "start", label: t("schedule.start"), type: "datetime-local", required: true }, { name: "mins", label: t("schedule.minutes"), type: "number", value: Math.round((Date.parse(x.end) - Date.parse(x.start)) / 60000) }] }); if (!v) return; const s = new Date(v.start).toISOString(); try { await post(`/v1/appointments/${x.id}/reschedule`, { newAppointmentId: uid("appt"), start: s, end: new Date(Date.parse(s) + v.mins * 60000).toISOString(), expectedRev: a.rev }); close(); load(); } catch (er) { toast(er.friendly, "bad"); } } }, t("ap.reschedule")),
          ["BOOKED", "CONFIRMED", "CHECKED_IN"].includes(x.state.state) && h("button", { class: "btn danger", onClick: async () => { const r = await confirmDialog({ title: t("ap.cancel"), text: t("ap.cancelText"), needReason: true, tone: "bad", confirmLabel: t("ap.cancel") }); if (!r) return; try { await post(`/v1/appointments/${x.id}/events/cancel`, { note: r.reason, expectedRev: a.rev }); close(); load(); } catch (er) { toast(er.friendly, "bad"); } } }, t("ap.cancel")),
          ["BOOKED", "CONFIRMED"].includes(x.state.state) && h("button", { class: "btn ghost", onClick: async () => { try { await post(`/v1/appointments/${x.id}/events/no_show`, { expectedRev: a.rev }); close(); load(); } catch (er) { toast(er.friendly, "bad"); } } }, t("ap.noShow"))] : [])] });
  }
  await load(); if (patient && app.can("dental.front_desk")) book();
});
