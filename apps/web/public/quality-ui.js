// Wave 2 world-class screens: staff credentials (S12), follow-ups (R02/R12), coded assessment and prior studies in the report editor (R02/R01),
// contrast safety fields in the screening form (R05). Presentation only: the API decides every rule. Text is written with textContent only (strict CSP).
export const SCHEME_CATEGORIES = {
  BIRADS: ["0", "1", "2", "3", "4A", "4B", "4C", "5", "6"], TIRADS: ["TR1", "TR2", "TR3", "TR4", "TR5"],
  LIRADS: ["LR-NC", "LR-1", "LR-2", "LR-3", "LR-4", "LR-5", "LR-M", "LR-TIV"], LUNGRADS: ["0", "1", "2", "3", "4A", "4B", "4X"],
};
const LATERAL = new Set(["BIRADS", "TIRADS"]);

export function initQuality({ api, tr, errText, el, $, toast, getToken }) {
  const fail = (e) => toast(errText(e), true);
  const date = (v) => (v ? String(v).slice(0, 10) : "—");

  // ---------------------------------------------------------------- coded assessment (report editor)
  function fillCategories(form, keep) {
    const scheme = form.elements.saScheme.value; const sel = form.elements.saCategory; sel.replaceChildren();
    for (const c of SCHEME_CATEGORIES[scheme] ?? []) { const o = el("option", c); o.value = c; sel.append(o); }
    sel.disabled = !scheme; form.elements.saSide.disabled = !LATERAL.has(scheme);
    if (keep) sel.value = keep;
    if (!LATERAL.has(scheme)) form.elements.saSide.value = "";
  }
  function setStructured(form, s) { form.elements.saScheme.value = s?.scheme ?? ""; fillCategories(form, s?.category); form.elements.saSide.value = s?.laterality ?? ""; }
  /** The coded assessment to send with the draft, or undefined when none is chosen. */
  function structuredOf(form) {
    const scheme = form.elements.saScheme.value; if (!scheme) return undefined;
    return { scheme, category: form.elements.saCategory.value, ...(LATERAL.has(scheme) && form.elements.saSide.value ? { laterality: form.elements.saSide.value } : {}) };
  }
  const radform = $("#radform");
  if (radform) radform.elements.saScheme.addEventListener("change", () => fillCategories(radform));

  // ---------------------------------------------------------------- prior studies (report editor)
  async function loadPriors(examId) {
    const box = $("#repriors"); if (!box) return; box.replaceChildren(el("p", tr("loading"), "hint"));
    let r; try { r = await api("GET", `/v1/exams/${encodeURIComponent(examId)}/priors`); } catch (e) { box.replaceChildren(el("p", errText(e), "err")); return; }
    // R06 imported outside studies and R01 the archive's own studies for this patient (patient-level query), after the centre's priors
    const extra = [];
    for (const o of r.outside ?? []) { const c = el("div", undefined, "item cand"); const h = el("span", undefined, "meta"); h.append(el("strong", o.accession, "mono"), el("span", o.modality), el("span", tr("priorsOutside"), "tag"), el("span", `${date(o.studyDate)} · ${o.originInstitution ?? ""}`)); c.append(h); extra.push(c); }
    for (const a of r.archive?.studies ?? []) { const c = el("div", undefined, "item cand"); const h = el("span", undefined, "meta"); h.append(el("strong", a.accessionNumber ?? "—", "mono"), el("span", a.modality), el("span", tr("priorsArchive"), "tag"), el("span", `${date(a.studyDate)}${a.description ? ` · ${a.description}` : ""}`)); c.append(h); extra.push(c); }
    if (r.archive?.error) extra.push(el("p", tr("priorsArchiveDown"), "hint"));
    if (!r.priors.length) { box.replaceChildren(el("p", tr("priorsNone"), "hint"), ...extra); return; }
    box.replaceChildren(...r.priors.map((p) => {
      const card = el("div", undefined, "item cand"); const head = el("span", undefined, "meta");
      head.append(el("strong", p.accession, "mono"), el("span", p.modality), el("span", tr(`rel_${p.relevance}`), "tag"), el("span", `${date(p.performedAt)} · ${tr("priorsAge").replace("{d}", String(p.ageDays))}`));
      card.append(head);
      if (p.impression) { const q = el("p", p.impression); q.dir = "auto"; card.append(el("span", tr("impression"), "hint"), q); } else card.append(el("p", tr("priorsNoReport"), "hint"));
      return card;
    }), ...extra);
  }

  // ---------------------------------------------------------------- contrast safety (screening form)
  /** Contrast fields appended to a screening form for a modality that can take contrast; returns a reader for the request body. */
  function contrastFields(form) {
    const fs = el("fieldset", undefined, "stack"); fs.append(el("legend", tr("ctTitle")));
    const planned = el("input"); planned.type = "checkbox"; planned.name = "ctPlanned"; const pl = el("label", undefined, "check"); pl.append(planned, el("span", tr("ctPlanned")));
    const egfr = el("input"); egfr.type = "number"; egfr.min = "0"; egfr.max = "250"; egfr.step = "1"; egfr.name = "ctEgfr"; egfr.dir = "ltr"; const el1 = el("label", tr("ctEgfr")); el1.append(egfr);
    const when = el("input"); when.type = "date"; when.name = "ctEgfrDate"; const el2 = el("label", tr("ctEgfrDate")); el2.append(when);
    const sel = (name, key) => { const s = el("select"); s.name = name; for (const v of ["UNKNOWN", "NO", "YES"]) { const o = el("option", tr("ans_" + v)); o.value = v; s.append(o); } const l = el("label", tr(key)); l.append(s); return [l, s]; };
    const [al, alS] = sel("ctAllergy", "ctAllergy"); const [pr, prS] = sel("ctPrior", "ctPrior");
    const out = el("p", "", "hint"); out.setAttribute("role", "status");
    const detail = el("div", undefined, "stack"); detail.append(el1, el2, al, pr); detail.hidden = true;
    planned.addEventListener("change", () => { detail.hidden = !planned.checked; });
    fs.append(pl, detail, el("p", tr("ctHint"), "hint"), out); form.insertBefore(fs, form.lastElementChild?.previousElementSibling?.previousElementSibling ?? null);
    return {
      read: () => (planned.checked ? { planned: true, allergy: alS.value, priorReaction: prS.value, ...(egfr.value !== "" && when.value ? { egfr: { value: Number(egfr.value), measuredAt: new Date(`${when.value}T00:00:00`).toISOString() } } : {}) } : undefined),
      show: (cs) => { out.textContent = !cs ? "" : cs.status === "STOP_RADIOLOGIST_DECIDES" ? `${tr("ctStop")}: ${cs.stops.map((s) => tr("cts_" + s)).join(", ")}` : cs.status === "NO_STOP" ? tr("ctNoStop") : ""; out.className = cs?.status === "STOP_RADIOLOGIST_DECIDES" ? "err" : "hint"; },
    };
  }

  // ---------------------------------------------------------------- credentials (administration)
  async function loadCredentials() {
    const list = $("#credlist"); if (!list) return;
    let rows = []; try { rows = (await api("GET", "/v1/credentials")).credentials; } catch (e) { list.replaceChildren(el("p", errText(e), "hint")); return; }
    if (!rows.length) list.replaceChildren(el("p", tr("credNone"), "hint"));
    else list.replaceChildren(...rows.map((c) => {
      const row = el("div", undefined, "item cand");
      const who = el("strong", c.staffRef, "mono"); who.dir = "ltr";
      const st = el("span", tr(`cs_${c.effectiveStatus}`), `badge ${c.effectiveStatus === "VERIFIED" ? "ok" : c.effectiveStatus === "UNVERIFIED" ? "warn" : "bad"}`);
      row.append(who, el("span", tr(`ck_${c.kind}`)), el("span", `${c.issuer} · ${tr("credExpires")} ${date(c.expiresOn)}`), st);
      const act = (key, path, needReason) => { const b = el("button", tr(key), "btn ghost sm"); b.type = "button";
        b.addEventListener("click", async () => { let body = {}; if (needReason) { const reason = prompt(tr("reason")); if (!reason) return; body = { reason }; }
          try { await api("POST", `/v1/credentials/${encodeURIComponent(c.credentialId)}/${path}`, body); toast(tr("done")); void loadCredentials(); } catch (e) { fail(e); } }); return b; };
      if (c.status === "UNVERIFIED") row.append(act("credVerify", "verify", false));
      if (c.status === "VERIFIED") row.append(act("credSuspend", "suspend", true));
      if (c.status !== "REVOKED") row.append(act("credRevoke", "revoke", true));
      return row;
    }));
    const alerts = $("#credalerts");
    try { const a = await api("GET", "/v1/credentials/alerts"); alerts.replaceChildren(...a.alerts.map((x) => { const p = el("p", `${x.staffRef} · ${tr(`ck_${x.kind}`)} · ${tr(`al_${x.level}`)} · ${date(x.expiresOn)}`, x.level === "EXPIRED" ? "err" : "banner warn"); p.setAttribute("role", "note"); return p; })); }
    catch { alerts.replaceChildren(); }
  }
  $("#credform")?.addEventListener("submit", async (ev) => {
    ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target)); $("#crederr").textContent = "";
    try { await api("POST", "/v1/credentials", { staffRef: f.staffRef.trim(), kind: f.kind, issuer: f.issuer, number: f.number, ...(f.issuedOn ? { issuedOn: f.issuedOn } : {}), ...(f.expiresOn ? { expiresOn: f.expiresOn } : {}) }); ev.target.reset(); toast(tr("done")); void loadCredentials(); }
    catch (e) { $("#crederr").textContent = errText(e); }
  });

  // ---------------------------------------------------------------- follow-ups (administration)
  async function loadFollowups() {
    const list = $("#fulist"); if (!list) return;
    let rows = []; try { rows = (await api("GET", "/v1/followups?status=OPEN")).followups; } catch (e) { list.replaceChildren(el("p", errText(e), "hint")); return; }
    if (!rows.length) { list.replaceChildren(el("p", tr("fuNone"), "hint")); return; }
    list.replaceChildren(...rows.map((f) => {
      const row = el("div", undefined, "item cand");
      row.append(el("strong", `${f.scheme} ${f.category}`), el("span", tr(`fa_${f.action}`)), el("span", `${tr("fuDue")} ${date(f.dueOn)}`, f.overdue ? "badge bad" : "badge"));
      for (const o of ["BOOKED", "DONE", "DECLINED", "NOT_NEEDED"]) { const b = el("button", tr(`fo_${o}`), "btn ghost sm"); b.type = "button";
        b.addEventListener("click", async () => { const body = { outcome: o }; if (o === "DECLINED" || o === "NOT_NEEDED") { const reason = prompt(tr("reason")); if (!reason) return; body.reason = reason; }
          try { await api("POST", `/v1/followups/${encodeURIComponent(f.id)}/close`, body); toast(tr("done")); void loadFollowups(); } catch (e) { fail(e); } }); row.append(b); }
      return row;
    }));
  }

  // ---------------------------------------------------------------- analytics and turnaround (overview, administrators)
  const range = () => ({ from: $("#ovfrom")?.value, to: $("#ovto")?.value });
  const num = (v) => (v === null || v === undefined ? tr("anNoData") : String(v));
  async function loadAnalytics() {
    const block = $("#anblock"); if (!block) return; const { from, to } = range(); if (!from || !to) return;
    const by = $("#anby").value;
    let k; try { k = await api("GET", `/v1/analytics/kpis?from=${from}&to=${to}&by=${encodeURIComponent(by)}`); block.hidden = false; } catch { block.hidden = true; return; }
    const table = el("table"); const head = el("tr"); for (const h of ["anKpi", "anGroup", "anValue", "anOf"]) head.append(el("th", tr(h))); table.append(head);
    for (const x of k.kpis) { const tr2 = el("tr"); tr2.append(el("td", tr(`kpi_${x.id}`)), el("td", x.group), el("td", num(x.value)), el("td", `${x.numerator} / ${x.denominator}`)); table.append(tr2); }
    const box = $("#ankpis"); box.replaceChildren(table); if (!k.capacityConfigured) box.append(el("p", tr("anNoCapacity"), "hint"));
    try {
      const t = await api("GET", `/v1/analytics/turnaround?from=${from}&to=${to}`); const tt = el("table"); const th = el("tr"); for (const h of ["modality", "anPriority", "anSigned", "anMedian", "anTarget", "anOver"]) th.append(el("th", tr(h))); tt.append(th);
      for (const g of t.byModalityPriority) { const r = el("tr"); r.append(el("td", g.modality), el("td", tr(`pri_${g.priority}`)), el("td", String(g.signed)), el("td", num(g.medianMinutes)), el("td", num(g.targetMinutes)), el("td", String(g.overTarget))); tt.append(r); }
      const late = el("p", tr("anLate").replace("{n}", String(t.openPastTarget.length)), t.openPastTarget.length ? "banner warn" : "hint");
      $("#antat").replaceChildren(tt, late, ...(t.targetsConfigured ? [] : [el("p", tr("anNoTargets"), "hint")]));
    } catch (e) { $("#antat").replaceChildren(el("p", errText(e), "hint")); }
  }
  $("#anrun")?.addEventListener("click", () => void loadAnalytics());
  $("#ancsv")?.addEventListener("click", async () => {
    const { from, to } = range(); if (!from || !to) return;
    try { const res = await fetch(`/v1/analytics/kpis.csv?from=${from}&to=${to}&by=${encodeURIComponent($("#anby").value)}`, { headers: { authorization: `Bearer ${getToken()}` } });
      if (!res.ok) throw Object.assign(new Error(String(res.status)), { data: await res.json().catch(() => ({})) }); const csv = await res.text();
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); const a = el("a"); a.href = url; a.download = `kpis-${from}-${to}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000); }
    catch (e) { fail(e); }
  });

  return { setStructured, structuredOf, fillCategories, loadPriors, contrastFields, loadCredentials, loadFollowups, loadAnalytics };
}
