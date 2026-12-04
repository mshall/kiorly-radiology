// Wave 2 operations screens: digital forms (S03), insurance claims (S06), stock (S10) and data-subject requests (S19). Presentation only: the API decides
// every rule (states, permissions, flags). Text is written with textContent only (strict CSP); every control has a visible label (axe).

export function initOps({ api, tr, errText, el, $, toast, getLang }) {
  const fail = (e) => toast(errText(e), true);
  const money = (m, cur) => new Intl.NumberFormat(getLang() === "ar" ? "ar-EG" : "en-GB", { style: "currency", currency: cur || "EGP" }).format((Number(m) || 0) / 100);
  const btn = (label, fn, cls = "btn sm") => { const b = el("button", label, cls); b.type = "button"; b.addEventListener("click", async () => { b.disabled = true; try { await fn(); } catch (e) { fail(e); } finally { b.disabled = false; } }); return b; };
  const empty = (box, key) => box.replaceChildren(el("p", tr(key), "hint"));

  // ---------------------------------------------------------------- S03 forms
  async function loadForms() {
    const box = $("#oplforms"); if (!box) return;
    let forms = []; try { forms = (await api("GET", "/v1/forms")).forms; } catch (e) { box.replaceChildren(el("p", errText(e), "hint")); return; }
    if (!forms.length) return empty(box, "frmNone");
    const latest = new Map(); for (const f of forms) if (!latest.has(f.templateRef)) latest.set(f.templateRef, f);
    box.replaceChildren(...[...latest.values()].map((f) => {
      const row = el("div", "", "item"); const title = f.title?.[getLang()] ?? f.title?.en ?? f.templateRef;
      row.append(el("strong", `${title}`), el("span", ` · ${f.templateRef} v${f.version} · ${tr(`st_${f.status}`)}${f.requiresSignature ? ` · ${tr("frmSigned")}` : ""}`, "hint"));
      if (f.status === "DRAFT") row.append(btn(tr("frmPublish"), async () => { await api("POST", `/v1/forms/${encodeURIComponent(f.templateRef)}/publish`, {}); toast(tr("done")); await loadForms(); }));
      if (f.status === "PUBLISHED") row.append(btn(tr("frmRetire"), async () => { await api("POST", `/v1/forms/${encodeURIComponent(f.templateRef)}/retire`); toast(tr("done")); await loadForms(); }, "btn ghost sm"));
      return row;
    }));
  }
  $("#opformform")?.addEventListener("submit", async (ev) => {
    ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target)); $("#opformerr").textContent = "";
    const fields = String(f.fields || "").split("\n").map((l) => l.split("|").map((x) => x.trim())).filter((p) => p[0]).map(([id, kind, en, ar, req]) => ({ id, kind: kind === "TEXT" ? "TEXT" : "YES_NO", label: { en: en || id, ar: ar || en || id }, required: req === "required" }));
    try { await api("POST", "/v1/forms", { templateRef: f.templateRef, kind: f.kind, title: { en: f.titleEn, ar: f.titleAr || f.titleEn }, fields }); ev.target.reset(); toast(tr("done")); await loadForms(); } catch (e) { $("#opformerr").textContent = errText(e); }
  });

  // ---------------------------------------------------------------- S06 claims
  async function loadClaims() {
    const box = $("#oplclaims"); if (!box) return;
    let r; try { r = await api("GET", "/v1/insurance/claims"); } catch (e) { box.replaceChildren(el("p", errText(e), "hint")); return; }
    if (!r.claims.length) return empty(box, "clNone");
    box.replaceChildren(...r.claims.map((c) => {
      const row = el("div", "", "item");
      row.append(el("strong", `${c.payer?.payerRef ?? c.payer ?? ""} · ${tr(`cs_${c.status}`)}`), el("span", ` · ${tr("clTotal")} ${money(c.totalMinor, c.currency)}${c.approvedMinor !== undefined ? ` · ${tr("clApproved")} ${money(c.approvedMinor, c.currency)}` : ""}${c.paidMinor !== undefined ? ` · ${tr("clPaid")} ${money(c.paidMinor, c.currency)}` : ""}`, "hint"));
      const act = (a) => btn(tr(`ca_${a}`), async () => { await api("POST", `/v1/insurance/claims/${encodeURIComponent(c.claimId)}/${a}`, {}); toast(tr("done")); await loadClaims(); }, a === "cancel" ? "btn ghost sm" : "btn sm");
      if (c.status === "DRAFT") row.append(act("submit"), act("cancel")); if (c.status === "SUBMITTED") row.append(act("review"));
      return row;
    }));
  }

  // ---------------------------------------------------------------- S10 stock
  async function loadStock() {
    const box = $("#oplstock"); if (!box) return;
    let r; try { r = await api("GET", "/v1/stock?nearDays=60"); } catch (e) { box.replaceChildren(el("p", errText(e), "hint")); return; }
    const list = (title, rows, fmt) => { const s = el("div", "", "stack"); s.append(el("h3", tr(title))); if (!rows.length) s.append(el("p", tr("skNone"), "hint")); for (const x of rows) s.append(el("p", fmt(x), "item")); return s; };
    box.replaceChildren(list("skOnHand", r.onHand, (x) => `${x.sku} · ${x.qty}`), list("skNear", r.nearExpiry ?? [], (x) => `${x.sku} · ${x.lotNo ?? ""} · ${String(x.expiresOn ?? "").slice(0, 10)} · ${x.qty ?? ""}`), list("skReorder", r.reorder ?? [], (x) => `${x.sku} · ${x.suggestedQty ?? x.qty ?? ""}`));
  }
  $("#opstockform")?.addEventListener("submit", async (ev) => {
    ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target)); $("#opstockerr").textContent = "";
    try { await api("POST", "/v1/stock/receive", { sku: f.sku, locationRef: f.locationRef, qty: Number(f.qty), ...(f.lotNo ? { lotNo: f.lotNo } : {}), ...(f.expiresOn ? { expiresOn: f.expiresOn } : {}) }); ev.target.reset(); toast(tr("done")); await loadStock(); } catch (e) { $("#opstockerr").textContent = errText(e); }
  });
  $("#opstockexpire")?.addEventListener("click", async () => { try { await api("POST", "/v1/stock/expire"); toast(tr("done")); await loadStock(); } catch (e) { fail(e); } });

  // ---------------------------------------------------------------- S19 data requests
  async function loadRequests() {
    const box = $("#oplds"); if (!box) return;
    let r; try { r = await api("GET", "/v1/data-requests"); } catch (e) { box.replaceChildren(el("p", errText(e), "hint")); return; }
    if (!r.requests.length) return empty(box, "dsNone");
    box.replaceChildren(...r.requests.map((q) => {
      const row = el("div", "", q.overdue ? "item warn" : "item");
      row.append(el("strong", `${tr(`dk_${q.kind}`)} · ${tr(`ds_${q.state}`)}`), el("span", ` · ${q.subjectRef} · ${tr("dsDue")} ${String(q.dueOn).slice(0, 10)}${q.overdue ? ` · ${tr("dsOverdue")}` : ""}`, "hint"));
      if (q.state === "RECEIVED") {
        const id = `dsid-${q.requestId}`; const lab = el("label", ""); const sp = el("span", tr("dsIdMethod")); const inp = el("input"); inp.id = id; inp.name = "identityMethod"; lab.append(sp, inp); row.append(lab);
        row.append(btn(tr("dsVerify"), async () => { await api("POST", `/v1/data-requests/${encodeURIComponent(q.requestId)}/move`, { to: "IDENTITY_VERIFIED", identityMethod: inp.value || "ID_DOCUMENT_CHECKED" }); toast(tr("done")); await loadRequests(); }));
      }
      if (q.state === "IDENTITY_VERIFIED") row.append(btn(tr("dsStart"), async () => { await api("POST", `/v1/data-requests/${encodeURIComponent(q.requestId)}/move`, { to: "IN_PROGRESS" }); toast(tr("done")); await loadRequests(); }));
      if ((q.kind === "ACCESS" || q.kind === "PORTABILITY") && ["IN_PROGRESS", "IDENTITY_VERIFIED"].includes(q.state)) row.append(btn(tr("dsExport"), async () => { const m = await api("GET", `/v1/data-requests/${encodeURIComponent(q.requestId)}/export`); toast(`${tr("done")} · ${Object.keys(m ?? {}).length}`); }, "btn ghost sm"));
      return row;
    }));
  }
  $("#opdsform")?.addEventListener("submit", async (ev) => {
    ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target)); $("#opdserr").textContent = "";
    try { await api("POST", "/v1/data-requests", { patientKey: f.patientKey.trim(), kind: f.kind }); ev.target.reset(); toast(tr("done")); await loadRequests(); } catch (e) { $("#opdserr").textContent = errText(e); }
  });

  const loadAll = () => Promise.all([loadForms(), loadClaims(), loadStock(), loadRequests()]);
  return { loadAll };
}
