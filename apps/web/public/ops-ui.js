import { intl, legacy } from "./locale.js";
// Wave 2 operations screens: digital forms (S03), insurance claims (S06), stock (S10) and data-subject requests (S19). Presentation only: the API decides
// every rule (states, permissions, flags). Text is written with textContent only (strict CSP); every control has a visible label (axe).

export function initOps({ api, tr, errText, el, $, toast, getLang }) {
  const fail = (e) => toast(errText(e), true);
  const money = (m, cur) => new Intl.NumberFormat(intl(getLang(), "en-GB"), { style: "currency", currency: cur || "EGP" }).format((Number(m) || 0) / 100);
  const btn = (label, fn, cls = "btn sm") => { const b = el("button", label, cls); b.type = "button"; b.addEventListener("click", async () => { b.disabled = true; try { await fn(); } catch (e) { fail(e); } finally { b.disabled = false; } }); return b; };
  const empty = (box, key) => box.replaceChildren(el("p", tr(key), "hint"));

  // ---------------------------------------------------------------- S03 forms
  async function loadForms() {
    const box = $("#oplforms"); if (!box) return;
    let forms = []; try { forms = (await api("GET", "/v1/forms")).forms; } catch (e) { box.replaceChildren(el("p", errText(e), "hint")); return; }
    if (!forms.length) return empty(box, "frmNone");
    const latest = new Map(); for (const f of forms) if (!latest.has(f.templateRef)) latest.set(f.templateRef, f);
    box.replaceChildren(...[...latest.values()].map((f) => {
      const row = el("div", "", "item"); const title = f.title?.[getLang()] ?? f.title?.[legacy(getLang())] ?? f.title?.en ?? f.templateRef;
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
    // what needs action first: one line per work queue that has something in it
    const q = await api("GET", "/v1/insurance/queues").catch(() => null);
    const lines = (q?.summary ?? []).filter((s) => s.count).map((s) => el("p", `${tr(`wq_${s.name}`)}: ${s.count}${Object.entries(s.openMinor).map(([cur, v]) => ` · ${money(v, cur)}`).join("")}`, "hint"));
    box.replaceChildren(...lines, ...r.claims.map((c) => {
      const row = el("div", "", "item");
      row.append(el("strong", `${c.payer?.payerRef ?? c.payer ?? ""} · ${tr(`cs_${c.status}`)}`), el("span", ` · ${tr("clTotal")} ${money(c.totalMinor, c.currency)}${c.approvedMinor !== undefined ? ` · ${tr("clApproved")} ${money(c.approvedMinor, c.currency)}` : ""}${c.paidMinor !== undefined ? ` · ${tr("clPaid")} ${money(c.paidMinor, c.currency)}` : ""}`, "hint"));
      const act = (a) => btn(tr(`ca_${a}`), async () => { await api("POST", `/v1/insurance/claims/${encodeURIComponent(c.claimId)}/${a}`, {}); toast(tr("done")); await loadClaims(); }, a === "cancel" ? "btn ghost sm" : "btn sm");
      if (c.status === "DRAFT") row.append(act("submit"), act("cancel")); if (c.status === "SUBMITTED") row.append(act("review"));
      if (c.status === "REJECTED" || c.status === "PARTIALLY_APPROVED") row.append(appealBox(c.claimId));
      return row;
    }));
  }
  // a disputed answer is recorded and followed up; it never changes an amount by itself
  function appealBox(claimId) {
    const box = el("div", "", "stack"), path = `/v1/insurance/claims/${encodeURIComponent(claimId)}/appeals`;
    const show = async () => {
      const { items } = await api("GET", path);
      const open = items.find((a) => !a.outcome);
      box.replaceChildren(...items.map((a) => el("p", `${a.reason} · ${tr(`ap_${a.outcome ?? "OPEN"}`)}`, "hint")));
      if (open) { box.append(...["UPHELD", "OVERTURNED", "WITHDRAWN"].map((o) => btn(tr(`ap_${o}`), async () => { await api("POST", `/v1/insurance/appeals/${open.id}/decide`, { outcome: o }); toast(tr("done")); await loadClaims(); }, "btn ghost sm"))); return; }
      const reason = el("input"); reason.setAttribute("aria-label", tr("apReason")); reason.placeholder = tr("apReason");
      box.append(reason, btn(tr("apFile"), async () => { await api("POST", path, { reason: reason.value }); toast(tr("done")); await loadClaims(); }, "btn sm"));
    };
    box.append(btn(tr("wq_appealsOpen"), show, "btn ghost sm"));
    return box;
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

  // ---------------------------------------------------------------- S08 replies to the centre's Kiorly reviews
  async function loadReviews() {
    const box = $("#oplreviews"); if (!box) return;
    let r; try { r = await api("GET", "/v1/reviews?unreplied=false"); } catch (e) { box.replaceChildren(el("p", errText(e), "hint")); return; }
    if (r.configured === false) return empty(box, "rvNotConfigured");
    if (!r.items.length) return empty(box, "rvNone");
    box.replaceChildren(...r.items.map((v) => {
      const row = el("div", "", "item stack");
      row.append(el("strong", `${"★".repeat(Math.max(0, Math.min(5, v.overall)))}${"☆".repeat(5 - Math.max(0, Math.min(5, v.overall)))} · ${String(v.createdAt).slice(0, 10)}${v.author ? ` · ${v.author}` : ""}`));
      if (v.comment) { const q = el("p", v.comment); q.dir = "auto"; row.append(q); } else if (v.commentPending) row.append(el("p", tr("rvPending"), "hint"));
      if (v.reply) { const q = el("p", `${tr("rvYourReply")}: ${v.reply.text}`, "hint"); q.dir = "auto"; row.append(q); }
      const id = `rvt-${v.id}`; const lab = el("label", ""); const ta = el("textarea"); ta.id = id; ta.rows = 2; ta.maxLength = 1000; ta.value = v.reply?.text ?? ""; lab.append(el("span", tr("rvReply")), ta);
      const err = el("p", "", "err"); err.setAttribute("role", "alert");
      row.append(lab, err, btn(tr(v.reply ? "rvEdit" : "rvSend"), async () => {
        err.textContent = "";
        try { await api("PUT", `/v1/reviews/${encodeURIComponent(v.id)}/reply`, { text: ta.value }); toast(tr("done")); await loadReviews(); }
        catch (e) { err.textContent = (e?.data?.error ?? e?.data?.code) === "REPLY_NEEDS_REPHRASE" ? tr("rvRephrase") : errText(e); }
      }));
      return row;
    }));
  }
  const loadAll = () => Promise.all([loadForms(), loadClaims(), loadStock(), loadRequests(), loadReviews()]);
  return { loadAll };
}
