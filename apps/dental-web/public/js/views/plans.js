import { app } from "../main.js";
import { h, table, badge, empty, field, input, select, toast, banner, confirmDialog, formDialog, modal, stateBadge, uid, money, dOnly, dl, clear } from "../ui.js";
import { get, post } from "../api.js";
import { t, lang, digits } from "../i18n.js";
import { toothLabel } from "../odontogram.js";
import { signConsentDialog } from "./records.js";

const ST = (s) => stateBadge(s);
/** Treatment planning: phases, items on teeth and surfaces, sessions, dependencies, estimate from the organisation's fee schedule, presentation, consent and acceptance. Payment and insurance never gate clinical work. */
export async function plansTab({ ref, patient, reload }) {
  const { plans } = await get(`/v1/patients/${encodeURIComponent(ref)}/plans`); const cat = (await get("/v1/catalog/procedures")); const minor = patient.age < (app.cfg?.minorAgeYears ?? 21);
  const proc = Object.fromEntries(cat.procedures.map((p) => [p.code, p])); const pname = (c) => (lang() === "ar" ? proc[c]?.nameAr : proc[c]?.nameEn) ?? c;
  const itemLabel = (i) => `${pname(i.procedureCode)}${i.tooth ? ` · ${toothLabel(app.cat, i.tooth, app.numbering)}` : ""}${i.surfaces?.length ? ` (${i.surfaces.join("")})` : ""}${i.quadrant ? ` · Q${digits(i.quadrant)}` : ""}${i.arch ? ` · ${t(`arch.${i.arch}`)}` : ""}`;
  const act = (fn) => async () => { try { await fn(); reload(); } catch (e) { toast(e.friendly, "bad"); } };

  async function builder() {
    const items = []; const list = h("div", { class: "stack", "aria-live": "polite" }); const total = h("div", { class: "muted" });
    const draw = () => { clear(list).append(...(items.length ? items.map((it, n) => h("div", { class: "item" }, h("span", {}, `${t("plans.phase")} ${digits(it.phase)} · ${itemLabel(it)} · ${digits(it.sessionsPlanned)} ${t("plans.sessions")}${it.dependsOn?.length ? ` · ← ${it.dependsOn.join(",")}` : ""}`), h("button", { class: "btn ghost sm", onClick: () => { items.splice(n, 1); draw(); } }, t("remove")))) : [h("p", { class: "muted" }, t("plans.noItems"))]));
      const sum = items.reduce((a, i) => a + (proc[i.procedureCode]?.priceMinor ?? 0), 0); const miss = [...new Set(items.filter((i) => proc[i.procedureCode]?.priceMinor == null).map((i) => i.procedureCode))]; total.textContent = `${t("plans.estimate")}: ${money(sum, cat.currency)}${miss.length ? ` · ${t("plans.missingPrices")}: ${miss.join(", ")}` : ""}`; };
    const pr = select(Object.entries(Object.groupBy(cat.procedures, (p) => p.category)).flatMap(([c, ps]) => ps.map((p) => [p.code, `${t(`pc.${c}`)} · ${lang() === "ar" ? p.nameAr : p.nameEn}`])), cat.procedures[0].code);
    const tooth = select(app.cat.teeth.map((x) => [String(x.fdi), `${toothLabel(app.cat, x.fdi, app.numbering)} · ${lang() === "ar" ? x.nameAr : x.nameEn}`]), "16"); const surf = input({ placeholder: "O, M, D", "aria-label": t("chart.surfaces") }); const quad = select([["1", "1"], ["2", "2"], ["3", "3"], ["4", "4"]], "1"); const arch = select([["UPPER", t("arch.UPPER")], ["LOWER", t("arch.LOWER")]], "UPPER");
    const phase = input({ type: "number", min: "1", max: "9", value: "1" }); const sess = input({ type: "number", min: "1", max: "40", value: "" }); const dep = select([["", "—"]], "");
    const scopeRows = h("div", { class: "form cols" });
    const fillDeps = () => { clear(dep).append(h("option", { value: "" }, "—"), ...items.map((i) => h("option", { value: i.id }, `${i.id}: ${pname(i.procedureCode)}`))); };
    const scope = () => { const p = proc[pr.value]; clear(scopeRows); sess.value = String(p.defaultSessions); if (p.scope === "TOOTH" || p.scope === "SURFACES") scopeRows.append(field(t("chart.tooth"), tooth)); if (p.scope === "SURFACES") scopeRows.append(field(t("chart.surfaces"), surf, { hint: t("plans.surfHint") })); if (p.scope === "QUADRANT") scopeRows.append(field(t("plans.quadrant"), quad)); if (p.scope === "ARCH") scopeRows.append(field(t("plans.arch"), arch));
      scopeRows.append(h("div", { class: "hint" }, [p.requiresConsent && t("plans.needsConsent"), p.requiresImaging.length && `${t("plans.needsImaging")}: ${p.requiresImaging.map((m) => t(`im.${m}`)).join(" / ")}`, p.labWork && t("plans.labWork")].filter(Boolean).join(" · "))); };
    pr.addEventListener("change", scope); scope();
    const add = () => { const p = proc[pr.value]; const it = { id: `i${items.length + 1}`, procedureCode: p.code, phase: Number(phase.value) || 1, sessionsPlanned: Number(sess.value) || p.defaultSessions };
      if (p.scope === "TOOTH" || p.scope === "SURFACES") it.tooth = Number(tooth.value); if (p.scope === "SURFACES") it.surfaces = surf.value.toUpperCase().split(/[ ,]+/).filter(Boolean); if (p.scope === "QUADRANT") it.quadrant = Number(quad.value); if (p.scope === "ARCH") it.arch = arch.value; if (dep.value) it.dependsOn = [dep.value]; items.push(it); fillDeps(); draw(); };
    const body = h("div", { class: "stack" }, h("div", { class: "form cols" }, field(t("plans.procedure"), pr), field(t("plans.phase"), phase), field(t("plans.sessions"), sess), field(t("plans.dependsOn"), dep)), scopeRows, h("button", { class: "btn ocean", type: "button", onClick: add }, t("plans.addItem")), list, total); draw();
    modal({ title: t("plans.new"), wide: true, body, actions: (close) => [h("button", { class: "btn ghost", onClick: () => close() }, t("cancel")), h("button", { class: "btn", onClick: async () => { if (!items.length) { toast(t("plans.noItems"), "bad"); return; } try { await post("/v1/plans", { planId: uid("plan"), patientRef: ref, items }); toast(t("saved"), "ok"); close(); reload(); } catch (e) { toast(e.friendly, "bad"); } } }, t("plans.saveDraft"))] });
  }

  async function accept(p) {
    const cid = await signConsentDialog({ patientRef: ref, planId: p.id, kinds: ["TREATMENT_PLAN", "GENERAL_TREATMENT"], minor }); if (!cid) return;
    const g = minor ? await formDialog({ title: t("plans.guardian"), fields: [{ name: "guardianRef", label: t("consent.guardianRef"), required: true }] }) : { guardianRef: "" }; if (!g) return;
    try { await post(`/v1/plans/${p.id}/accept`, { by: minor ? "GUARDIAN" : "PATIENT", consentRef: cid, ...(minor ? { guardianRef: g.guardianRef } : {}), expectedRev: p.rev }); toast(t("plans.accepted"), "ok"); reload(); } catch (e) { toast(e.friendly, "bad"); }
  }
  async function itemConsent(p, it) { const def = proc[it.procedureCode]; const cid = await signConsentDialog({ patientRef: ref, planId: p.id, itemId: it.id, minor, teeth: it.tooth ? [it.tooth] : [] }); if (!cid) return; try { await post(`/v1/plans/${p.id}/items/${it.id}/consent`, { consentRef: cid, expectedRev: p.rev }); reload(); } catch (e) { toast(e.friendly, "bad"); } void def; }
  async function estimate(p) { const e = await post(`/v1/plans/${p.id}/estimate`, {}, { key: crypto.randomUUID() }).catch((x) => { toast(x.friendly, "bad"); return null; }); if (!e) return; modal({ title: t("plans.estimate"), body: h("div", { class: "stack" }, table([{ label: t("plans.procedure"), render: (l) => pname(l.code) }, { label: t("price"), num: true, render: (l) => money(l.priceMinor, e.currency) }], e.lines), h("h3", {}, `${t("total")}: ${money(e.totalMinor, e.currency)}`), !e.complete && banner(`${t("plans.missingPrices")}: ${e.missingPrices.join(", ")}`, "warn")), actions: (c) => [h("button", { class: "btn", onClick: () => c() }, t("close"))] }); }

  const card = (pv) => {
    const p = pv.plan; const st = p.clinical.state; const phases = Object.entries(Object.groupBy(p.items, (i) => i.phase)); const done = p.items.filter((i) => i.status === "DONE").length; const live = p.items.filter((i) => i.status !== "CANCELLED").length;
    return h("div", { class: "card stack" }, h("div", { class: "row between" }, h("div", { class: "row" }, h("h2", {}, `${t("plans.plan")} v${digits(p.version)}`), ST(st)), h("div", { class: "row noprint" },
      h("button", { class: "btn ghost sm", onClick: () => estimate(pv) }, t("plans.estimate")),
      st === "DRAFT" && app.can("dental.plan") && h("button", { class: "btn sm", onClick: act(() => post(`/v1/plans/${p.id}/present`, { expectedRev: pv.rev })) }, t("plans.present")),
      st === "PRESENTED" && app.can("dental.plan") && h("button", { class: "btn sm", onClick: () => accept(pv) }, t("plans.accept")), st === "PRESENTED" && app.can("dental.plan") && h("button", { class: "btn ghost sm", onClick: act(() => post(`/v1/plans/${p.id}/decline`, { expectedRev: pv.rev })) }, t("plans.decline")),
      ["DRAFT", "PRESENTED", "ACCEPTED", "IN_PROGRESS"].includes(st) && app.can("dental.plan") && h("button", { class: "btn ghost sm", onClick: async () => { const r = await confirmDialog({ title: t("plans.cancel"), text: t("plans.cancelText"), tone: "bad", confirmLabel: t("plans.cancel") }); if (r) act(() => post(`/v1/plans/${p.id}/cancel`, { expectedRev: pv.rev }))(); } }, t("plans.cancel")))),
      h("div", { class: "pbar", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(live), "aria-valuenow": String(done), "aria-label": t("plans.progress") }, h("i", { style: null, "data-w": live ? Math.round((done / live) * 100) : 0 })), h("div", { class: "muted small" }, `${digits(done)} / ${digits(live)} ${t("plans.itemsDone")}`),
      p.acceptance && h("div", { class: "muted small" }, `${t("plans.acceptedBy")} ${t(p.acceptance.by === "GUARDIAN" ? "consent.byGuardian" : "consent.byPatient")} · ${dOnly(p.acceptance.at)}`),
      ...phases.map(([ph, its]) => h("div", { class: "phase" }, h("h3", {}, `${t("plans.phase")} ${digits(ph)}`), ...its.map((i) => { const def = proc[i.procedureCode];
        return h("div", { class: "item" }, h("div", {}, h("b", {}, itemLabel(i)), h("div", { class: "muted small" }, `${digits(i.sessionsDone)}/${digits(i.sessionsPlanned)} ${t("plans.sessions")} · ${t("plans.payment")}: ${t(`state.${i.payment.state}`)} · ${t("plans.insurance")}: ${t(`state.${i.insurance.state}`)}${i.consentRef ? ` · ${t("plans.consented")}` : ""}${i.dependsOn.length ? ` · ← ${i.dependsOn.join(",")}` : ""}`)),
          h("div", { class: "row noprint" }, ST(i.status === "PLANNED" ? "PLANNED" : i.status), def?.requiresConsent && !i.consentRef && ["ACCEPTED", "IN_PROGRESS"].includes(st) && app.can("dental.treat") && h("button", { class: "btn ghost sm", onClick: () => itemConsent(pv, i) }, t("plans.signConsent")),
            ["ACCEPTED", "IN_PROGRESS"].includes(st) && ["PLANNED", "IN_PROGRESS"].includes(i.status) && app.can("dental.treat") && h("button", { class: "btn sm", onClick: act(() => post(`/v1/plans/${p.id}/items/${i.id}/session`, { expectedRev: pv.rev })) }, t("plans.completeSession")),
            ["PLANNED", "IN_PROGRESS"].includes(i.status) && app.can("dental.plan") && h("button", { class: "btn ghost sm", onClick: async () => { const r = await confirmDialog({ title: t("plans.defer"), text: t("plans.deferText"), needReason: true, confirmLabel: t("plans.defer") }); if (r) act(() => post(`/v1/plans/${p.id}/items/${i.id}/status`, { status: "DEFERRED", reason: r.reason }))(); } }, t("plans.defer")))); }))));
  };
  const host = h("div", { class: "stack" }, h("div", { class: "row between" }, h("h2", {}, t("tab.plans")), app.can("dental.plan") && h("button", { class: "btn", onClick: builder }, t("plans.new"))), plans.length ? plans.map(card) : empty(t("plans.none"), t("plans.noneHint"), app.can("dental.plan") && h("button", { class: "btn", onClick: builder }, t("plans.new")), "schedule"));
  // progress bars: width is set through the CSSOM (allowed by the strict CSP), not an inline style attribute
  for (const i of host.querySelectorAll("i[data-w]")) i.style.inlineSize = `${i.dataset.w}%`;
  return host;
}
