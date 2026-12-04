// OB-29 Kiorex Connect screen (Mode B: a standalone centre asks to join the Kiorex marketplace). Presentation only: the API decides every step.
// Steps with their state, the provider-policy advice (engines adviceFor: display only, never an activation), terms, payout label, the signed request
// and the credentials Kiorex issues, shown ONCE. Server text is written with textContent only.
export function initConnect({ api, tr, errText, el, $, confirm }) {
  const box = $("#kxconnect"), msg = $("#cxmsg");
  if (!box) return { load: async () => {} };
  const say = (t, bad) => { msg.textContent = t; msg.className = bad ? "err" : "hint"; };
  const tag = (text, cls) => el("span", text, cls ? `tag ${cls}` : "tag");
  const STEP_CLS = { done: "ok", action_needed: "warn", waiting_kiorex: "", blocked: "bad" };
  let v = null;

  function render() {
    if (!v) return;
    $("#cxstatus").replaceChildren(tag(tr(`cxs_${v.status}`), v.status === "APPROVED" ? "ok" : v.status === "REJECTED" ? "bad" : ""));
    const bar = $("#cxbar"); bar.style.inlineSize = `${v.progress}%`; bar.parentElement.setAttribute("aria-valuenow", String(v.progress));
    $("#cxsteps").replaceChildren(...v.steps.map((s) => {
      const li = el("li", undefined, "item"); const row = el("div", undefined, "row");
      row.append(el("strong", tr(`cxk_${s.key}`)), el("span", undefined, "spacer"), tag(tr(`cxt_${s.status}`), STEP_CLS[s.status]));
      li.append(row); const hint = tr(`cxh_${s.key}`); if (hint !== `cxh_${s.key}`) li.append(el("span", hint, "hint"));
      return li;
    }));
    // provider policy advice: what Kiorex will ask for (documents and credentials), the risk tier; never a decision
    const pol = $("#cxpolicy"); pol.replaceChildren();
    if (v.providerPolicy) {
      const p = v.providerPolicy;
      pol.append(el("h3", tr("cxPolicy")), el("p", tr("cxPolicyHint"), "hint"));
      const list = (title, rows) => { if (!rows.length) return; pol.append(el("h4", title)); const ul = el("ul", undefined, "list"); for (const r of rows) { const li = el("li"); li.append(el("span", tr(`doc_${r.key}`) !== `doc_${r.key}` ? tr(`doc_${r.key}`) : r.key.replace(/_/g, " ")), document.createTextNode(" "), tag(tr(r.required ? "cxRequired" : "cxOptional"), r.required ? "warn" : "")); ul.append(li); } pol.append(ul); };
      list(tr("cxDocuments"), p.documents ?? []); list(tr("cxCredentials"), p.credentials ?? []);
      pol.append(el("p", `${tr("cxRisk")}: ${tr(`risk_${p.risk?.tier}`) !== `risk_${p.risk?.tier}` ? tr(`risk_${p.risk?.tier}`) : p.risk?.tier ?? "-"}`, "hint"));
      pol.append(el("p", tr("cxDecision"), "hint"));
    }
    $("#cxpayout").payoutLabel.value = v.payoutLabel ?? "";
    const terms = $("#cxtermsbtn"); terms.hidden = !!v.terms; $("#cxtermsdone").textContent = v.terms ? tr("cxTermsDone") : "";
    const req = $("#cxrequest"); req.hidden = !(v.canRequest || v.status === "REQUESTED" || v.status === "CHANGES_REQUESTED");
    req.enrolmentCode.closest("label").hidden = !v.enrolmentCodeRequired; req.enrolmentCode.required = !!v.enrolmentCodeRequired;
  }
  async function load() {
    try { v = await api("GET", "/v1/kiorex-connect"); box.hidden = false; render(); }
    catch (e) { if (e.data?.error === "FORBIDDEN") { box.hidden = true; return; } say(errText(e), true); }
  }
  const act = (fn) => async (ev) => { ev?.preventDefault?.(); say(""); try { v = await fn(); render(); say(tr("done")); } catch (e) { say(errText(e), true); } };
  $("#cxpayout").addEventListener("submit", act(() => api("PUT", "/v1/kiorex-connect/payout", { label: $("#cxpayout").payoutLabel.value })));
  $("#cxtermsbtn").addEventListener("click", act(() => api("POST", "/v1/kiorex-connect/terms", { version: v?.termsVersion })));
  $("#cxrequest").addEventListener("submit", async (ev) => {
    ev.preventDefault(); say("");
    const f = ev.currentTarget; if (!f.reportValidity()) return;
    if (!(await confirm({ title: "cxSendTitle", body: "cxSendBody", confirmKey: "cxSend", danger: false }))) return;
    try {
      const r = await api("POST", "/v1/kiorex-connect/request", { ...(f.enrolmentCode.value.trim() ? { enrolmentCode: f.enrolmentCode.value.trim() } : {}), ...(f.contactEmail.value.trim() ? { contactEmail: f.contactEmail.value.trim() } : {}) });
      v = r; render(); f.reset();
      // the credentials Kiorex issued, shown once: they are not stored readable here and are never shown again
      const c = r.credentials; const out = $("#cxcreds");
      if (c) { out.replaceChildren(el("p", tr("cxCredsOnce"), "banner warn"), ...[["cxClientKey", c.clientKey], ["cxClientSecret", c.clientSecret], ["cxWebhookSecret", c.webhookSecret]].map(([k, val]) => { const row = el("div", undefined, "row"); const code = el("code", val, "mono"); row.append(el("span", tr(k)), code); return row; })); out.hidden = false; }
      say(tr("cxSent"));
    } catch (e) { say(errText(e), true); }
  });
  return { load };
}
