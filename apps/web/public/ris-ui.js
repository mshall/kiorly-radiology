import { intl, legacy } from "./locale.js";
/** Names of services and templates: the language's own column when the API carries one (name_fr, name_es), else Arabic or English. Never translated here. */
const nameOf = (o, l) => (o["name_" + l] || (l === "ar" ? o.name_ar : "") || o.name_en);
// Radiology workspaces: bookings calendar (drag and drop), technician, reporting, critical results, billing, templates, policy, machines, onboarding.
// Presentation only: the API decides every rule. Server text is written with textContent only (strict CSP, no innerHTML).
import { renderDocument } from "./sealed-view.js";
import { confirmAction, emptyState } from "./ux.js";
import { enhanceCards } from "./kiorly-cards.js";
import { mountTwinlit } from "./twinlit-ui.js";

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Offset (ms) of a time zone at a given instant. */
function tzOffset(tz, at) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(at.getTime() / 1000) * 1000;
}
/** "2027-01-11" + "09:30" in the centre's zone -> ISO instant. */
export function zonedToIso(date, time, tz) {
  const [y, m, d] = date.split("-").map(Number), [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm); let t = guess - tzOffset(tz, new Date(guess)); t = guess - tzOffset(tz, new Date(t));
  return new Date(t).toISOString();
}
const partsIn = (iso, tz) => { const f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }); return f.format(new Date(iso)); };
const dayIn = (iso, tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

export function initRis({ api, tr, errText, el, $, getLang, T, show, onSignedOut, quality }) {
  const ask = (o) => confirmAction(tr, o);
  const showEmpty = (box, title, hint, action) => box.replaceChildren(emptyState(el, tr, title, hint, action));
  let me = null, catalog = null, tz = "UTC";
  const toast = (msg, bad) => { const t = $("#toast"); t.textContent = msg; t.className = bad ? "toast bad" : "toast"; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, 5000); };
  const fail = (e) => toast(errText(e), true);
  const can = (p) => !!me?.permissions?.includes(p);
  const money = (minor) => new Intl.NumberFormat(intl(getLang(), "en-GB"), { style: "currency", currency: "EGP" }).format(Number(minor) / 100);
  const when = (iso) => new Intl.DateTimeFormat(intl(getLang(), "en-GB"), { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  const state = (s) => tr("st_" + s) === "st_" + s ? s.replace(/_/g, " ").toLowerCase() : tr("st_" + s);
  const tone = (s) => (["COMPLETED", "RELEASED", "SIGNED", "PAID", "CHECKED_IN", "MATCHED", "ACQUIRED", "QC_PASSED"].includes(s) ? "ok" : ["NO_SHOW", "CANCELLED", "TRANSFER_FAILED", "INCOMPLETE", "QC_FAILED", "STUDY_HOLD", "REJECTED"].includes(s) ? "bad" : ["IN_REVIEW", "IN_PROGRESS", "DRAFT", "SCREENING_HOLD", "IDENTITY_HOLD"].includes(s) ? "warn" : "info");
  const tag = (s) => el("span", state(s), `tag ${tone(s)}`);
  const btn = (key, fn, cls) => { const b = el("button", tr(key), cls); b.type = "button"; b.addEventListener("click", () => fn(b)); return b; };
  const guard = (fn) => async (b) => { if (b) b.disabled = true; try { await fn(); } catch (e) { fail(e); } finally { if (b) b.disabled = false; } };
  const dlg = (id) => document.getElementById(id);
  const empty = (box, key) => { box.replaceChildren(el("p", tr(key), "hint")); };

  /** "My Website": centre administrators only, and only when the deployment set the workspace address; the server checks every action there. */
  function websiteLink() {
    const a = $("#mywebsite"), site = document.querySelector('meta[name="kiorly-my-website"]')?.content;
    if (!a) return;
    a.hidden = !(site?.startsWith("https://") && can("radiology.admin")); if (!a.hidden) a.href = site;
  }

  async function loadMe() {
    try { me = await api("GET", "/v1/me"); tz = me.org.timezone || "UTC"; $("#orgchip").textContent = me.org.name; $("#orgchip").hidden = false; $("#whochip").textContent = `${me.clinicalRole ? tr("role_" + me.clinicalRole) : me.role}`; websiteLink(); return true; }
    catch (e) { me = null; websiteLink(); $("#orgchip").hidden = true; $("#whochip").textContent = ""; if (e?.data?.error === "UNAUTHENTICATED") onSignedOut?.(); return false; }
  }
  async function loadCatalog() { try { catalog = await api("GET", "/v1/catalog"); } catch { catalog = null; } return catalog; }

  // ---------------- Overview ----------------
  async function overview() {
    // two refreshes can overlap (start-up and tab selection): each builds its own cards and attention list and only the latest one is shown
    const run = (overview.run = (overview.run ?? 0) + 1);
    const status = $("#ovstatus"), cardsEl = $("#ovcards"), attnEl = $("#ovattn"); status.textContent = "";
    const cards = document.createDocumentFragment(), attn = document.createElement("ul");
    if (!(await loadMe())) { status.textContent = tr("needSignin"); return; }
    const from = $("#ovfrom").value || ymd(new Date(Date.now() - 6 * 864e5)), to = $("#ovto").value || ymd(new Date()); $("#ovfrom").value = from; $("#ovto").value = to;
    const card = (label, value, alert) => { const c = el("div", undefined, alert ? "kpi alert" : "kpi"); c.append(el("b", String(value)), el("span", label)); cards.append(c); };
    try {
      if (can("radiology.admin")) {
        const k = await api("GET", `/v1/kpis?from=${from}&to=${to}`);
        card(tr("kExams"), k.volume.reduce((s, v) => s + v.exams, 0)); card(tr("kNoShow"), `${Math.round(k.bookings.noShowRate * 100)}%`);
        card(tr("kTat"), k.turnaround.length ? `${Math.round(Math.max(...k.turnaround.map((x) => Number(x.median_minutes))))} ${tr("min")}` : "-"); card(tr("kBilled"), money(k.billedMinor));
        card(tr("kCritAck"), k.critical.avg_ack_minutes == null ? "-" : `${k.critical.avg_ack_minutes} ${tr("min")}`, k.critical.unacknowledged > 0);
      }
      const crit = await api("GET", "/v1/critical"); const open = crit.filter((c) => !c.acknowledged);
      card(tr("kCritOpen"), open.length, open.length > 0);
      for (const c of open) { const li = el("li", undefined, "cand"); li.append(el("span", tr("critical"), "tag bad"), el("span", c.accession, "mono"), el("span", c.description)); if (c.manual_fallback) li.append(el("span", tr("critPhone"), "tag bad")); const go = el("button", tr("openCritical"), "ghost go"); go.type = "button"; go.addEventListener("click", () => document.querySelector("[data-tab=critical]").click()); li.append(go); attn.append(li); }
      if (can("radiology.sign")) { const q = await api("GET", "/v1/reviews/queue"); card(tr("kReview"), q.length); }
      if (!attn.children.length) attn.append(el("li", tr("emptyOverview"), "hint"));
      if (run !== overview.run) return;
      cardsEl.replaceChildren(cards); attnEl.replaceChildren(...attn.childNodes);
      status.textContent = `${from} - ${to}`;
      if (can("radiology.admin")) void mountTwinlit($("#twinlit"), { api, lang: getLang(), openCritical: open.length }).catch(() => {}); // licensed overview, only where the package is on the site
    } catch (e) { if (run === overview.run) status.textContent = errText(e); }
  }
  $("#ovrefresh").addEventListener("click", overview);

  // ---------------- Bookings calendar ----------------
  const bk = { date: ymd(new Date()), rows: [], sel: null };
  const HOURS = [8, 20];
  const slotTimes = () => { const out = []; for (let h = HOURS[0]; h < HOURS[1]; h++) for (const m of [0, 30]) out.push(`${pad(h)}:${pad(m)}`); return out; };
  async function calendar() {
    const cal = $("#bkcal"), status = $("#bkstatus"); $("#bkdate").value = bk.date; status.textContent = "";
    if (!(await loadMe())) { cal.replaceChildren(); status.textContent = tr("needSignin"); return; }
    if (!can("radiology.register")) { cal.replaceChildren(); status.textContent = tr("noAccess"); return; }
    try { await loadCatalog(); bk.rows = await api("GET", `/v1/bookings?date=${bk.date}`); } catch (e) { cal.replaceChildren(); status.textContent = errText(e); return; }
    const machines = catalog?.equipment ?? []; if (!machines.length) { $("#bkempty").replaceChildren(); empty(cal, "noMachines"); return; }
    const grid = el("div", undefined, "calgrid");
    for (const m of machines) {
      const col = el("div", undefined, "col"); col.append(el("h3", `${m.name}${m.status !== "IN_SERVICE" ? ` · ${tr("outOfService")}` : ""}`));
      for (const t of slotTimes()) {
        const s = el("div", undefined, "slot"); s.dataset.eq = m.id; s.dataset.time = t; s.append(el("time", t));
        for (const r of bk.rows.filter((x) => x.equipment_id === m.id && partsIn(x.starts_at, tz) === t && dayIn(x.starts_at, tz) === bk.date)) s.append(bookingChip(r));
        s.addEventListener("dragover", (e) => { if (m.status === "IN_SERVICE") { e.preventDefault(); s.classList.add("over"); } });
        s.addEventListener("dragleave", () => s.classList.remove("over"));
        s.addEventListener("drop", (e) => { e.preventDefault(); s.classList.remove("over"); const id = e.dataTransfer.getData("text/plain"); const r = bk.rows.find((x) => x.id === id); if (r) void move(r, m.id, t); });
        col.append(s);
      }
      grid.append(col);
    }
    cal.replaceChildren(grid); status.textContent = bk.rows.length ? `${bk.rows.length} ${tr("bookingsCount")}` : "";
    if (bk.rows.length) $("#bkempty").replaceChildren(); else showEmpty($("#bkempty"), "emptyBookings", "emptyBookingsHint", { key: "bkNew", run: () => $("#bknew").click() });
    if (bk.sel) { const r = bk.rows.find((x) => x.id === bk.sel); r ? detail(r) : closeDetail(); }
  }
  const movable = (r) => r.state === "CONFIRMED"; // the booking machine only reschedules a confirmed booking
  function bookingChip(r) {
    const b = el("div", `${partsIn(r.starts_at, tz)} ${r.patient_name ?? ""} · ${r.procedure}`, `bk s-${r.state}`); b.setAttribute("role", "button"); b.tabIndex = 0; b.setAttribute("aria-pressed", String(bk.sel === r.id)); b.setAttribute("aria-label", `${partsIn(r.starts_at, tz)} ${r.patient_name ?? ""} ${r.procedure} ${state(r.state)}`);
    b.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); b.click(); } });
    if (movable(r)) { b.draggable = true; b.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/plain", r.id); e.dataTransfer.effectAllowed = "move"; }); }
    b.addEventListener("click", () => { bk.sel = r.id; detail(r); for (const x of document.querySelectorAll(".bk")) x.setAttribute("aria-pressed", String(x === b)); });
    return b;
  }
  async function move(r, equipmentId, time) {
    if (!movable(r)) return;
    const startIso = zonedToIso(bk.date, time, tz), dur = Date.parse(r.ends_at) - Date.parse(r.starts_at), endIso = new Date(Date.parse(startIso) + dur).toISOString();
    try { const nid = crypto.randomUUID(); await api("POST", `/v1/bookings/${encodeURIComponent(r.id)}/reschedule`, { newBookingId: nid, equipmentId, start: startIso, end: endIso }); await api("POST", `/v1/bookings/${encodeURIComponent(nid)}/confirm`); toast(tr("moved")); bk.sel = null; closeDetail(); await calendar(); }
    catch (e) { fail(e); await calendar(); }
  }
  function closeDetail() { const d = $("#bkdetail"); d.hidden = true; d.replaceChildren(); bk.sel = null; }
  function detail(r) {
    const d = $("#bkdetail"); d.replaceChildren(); d.hidden = false;
    d.append(el("h3", `${r.patient_name ?? ""} · ${r.procedure}`), el("p", `${when(r.starts_at)} · ${r.equipment_name ?? ""}`, "hint")); d.append(tag(r.state));
    const CONFIRM = { cancel: ["cfCancelBooking", "cfCancelBookingBody"], "mark-no-show": ["cfNoShow", "cfNoShowBody"] };
    const row = el("div", undefined, "row"); const act = (key, ev, cls) => row.append(btn(key, guard(async () => { const c = CONFIRM[ev]; if (c && !(await ask({ title: c[0], body: c[1], confirmKey: key }))) return; await api("POST", `/v1/bookings/${encodeURIComponent(r.id)}/${ev}`); toast(tr("done")); await calendar(); }), cls));
    if (r.state === "REQUESTED") act("confirm", "confirm", "primary");
    if (r.state === "CONFIRMED") { act("checkIn", "check-in", "primary"); act("noShow", "mark-no-show", "ghost"); }
    if (["REQUESTED", "CONFIRMED", "CHECKED_IN"].includes(r.state)) act("cancel", "cancel", "danger");
    if (r.state === "CHECKED_IN" && !r.exam_id) row.append(btn("openExam", guard(async () => { await api("POST", "/v1/exams", { bookingId: r.id }); toast(tr("done")); await calendar(); }), "primary"));
    if (["CONFIRMED", "CHECKED_IN"].includes(r.state)) { row.append(btn("payCash", guard(async () => { await api("POST", `/v1/bookings/${encodeURIComponent(r.id)}/pay`, { how: "CASH" }); toast(tr("done")); }), "ghost")); }
    d.append(row);
    if (movable(r)) {
      const f = el("form", undefined, "row"); f.addEventListener("submit", (e) => e.preventDefault());
      const eq = el("select"); eq.setAttribute("aria-label", tr("machine")); for (const m of catalog.equipment) { const o = el("option", m.name); o.value = m.id; eq.append(o); } eq.value = r.equipment_id;
      const tm = el("select"); tm.setAttribute("aria-label", tr("start")); for (const t of slotTimes()) { const o = el("option", t); o.value = t; tm.append(o); } tm.value = partsIn(r.starts_at, tz);
      const go = btn("move", guard(() => move(r, eq.value, tm.value)), "primary"); f.append(eq, tm, go); d.append(f);
    }
    if (me?.kiorlyPay && !["CANCELLED", "NO_SHOW"].includes(r.state)) { const box = el("section", undefined, "stack kp"); box.setAttribute("aria-labelledby", `kph-${r.id}`); d.append(box); void onlinePay(box, r); }
    d.append(btn("close", closeDetail, "ghost"));
  }
  /** WS5 Kiorly Pay on a booking: deposit or full payment link, the gateway-confirmed status, refunds. The page never decides that money moved. */
  async function onlinePay(box, r) {
    const h = el("h4", tr("kpTitle")); h.id = `kph-${r.id}`; box.replaceChildren(h, el("p", tr("kpHint"), "hint"));
    let rows = []; try { rows = await api("GET", `/v1/bookings/${encodeURIComponent(r.id)}/online-payments`); } catch (e) { box.append(el("p", errText(e), "err")); return; }
    if (!rows.length) box.append(el("p", tr("kpNone"), "hint"));
    for (const x of rows) {
      const li = el("div", undefined, "item"); const m = el("div", undefined, "meta"); m.append(el("strong", tr("kp_" + x.purpose)), el("span", money(x.amountMinor), "mono"), el("span", tr("kps_" + x.status), `tag ${["SUCCEEDED", "PARTIALLY_REFUNDED"].includes(x.status) ? "ok" : ["FAILED", "CANCELED"].includes(x.status) ? "bad" : "warn"}`)); li.append(m);
      if (x.payUrl && ["REQUIRES_METHOD", "REQUIRES_ACTION"].includes(x.status)) { const inp = el("input"); inp.readOnly = true; inp.value = x.payUrl; inp.dir = "ltr"; inp.setAttribute("aria-label", tr("kpLink")); li.append(inp); }
      for (const f of x.refunds ?? []) li.append(el("p", `${tr("kpRefundAsked")}: ${money(f.amountMinor)} · ${tr("kps_" + (f.status === "SUCCEEDED" ? "REFUNDED" : f.status === "FAILED" ? "FAILED" : "PROCESSING"))}`, "hint"));
      const refundable = x.capturedMinor - x.refundedMinor - (x.refunds ?? []).filter((f) => f.status === "REQUESTED").reduce((a, f) => a + f.amountMinor, 0);
      if (refundable > 0 && can("radiology.finance.view")) li.append(btn("kpRefund", guard(async () => { const why = await ask({ title: "cfKpRefund", body: "cfKpRefundBody", confirmKey: "kpRefund", reason: true }); if (!why) return; try { await api("POST", `/v1/bookings/${encodeURIComponent(r.id)}/online-payments/${encodeURIComponent(x.intentId)}/refunds`, { amountMinor: refundable, reason: why }); }
        catch (e) { if (e?.data?.code !== "REFUND_NEEDS_APPROVAL") throw e; await api("POST", `/v1/bookings/${encodeURIComponent(r.id)}/refund-requests`, { amountMinor: refundable, reason: why }); toast(tr("rrSent")); return; }
        toast(tr("kpRefundAsked")); await onlinePay(box, r); }), "danger"));
      box.append(li);
    }
    if (["REQUESTED", "CONFIRMED", "CHECKED_IN"].includes(r.state)) { const row = el("div", undefined, "row"); for (const [k, purpose] of [["kpDeposit", "DEPOSIT"], ["kpFull", "FULL"]]) row.append(btn(k, guard(async () => { await api("POST", `/v1/bookings/${encodeURIComponent(r.id)}/online-payments`, { purpose }); await onlinePay(box, r); }), purpose === "FULL" ? "primary" : "ghost")); box.append(row); }
  }
  $("#bkdate").addEventListener("change", (e) => { if (e.target.value) { bk.date = e.target.value; closeDetail(); void calendar(); } });
  const shiftDay = (n) => { const d = new Date(`${bk.date}T12:00:00`); d.setDate(d.getDate() + n); bk.date = ymd(d); closeDetail(); void calendar(); };
  $("#bkprev").addEventListener("click", () => shiftDay(-1)); $("#bknext").addEventListener("click", () => shiftDay(1));
  $("#bknew").addEventListener("click", async () => {
    await loadCatalog(); const f = $("#bkform"); if (!catalog) return;
    const sv = f.elements.serviceId, eqs = f.elements.equipmentId; sv.replaceChildren(); eqs.replaceChildren();
    for (const s of catalog.services) { const o = el("option", `${nameOf(s, getLang())} (${s.modality})`); o.value = s.id; sv.append(o); }
    for (const m of catalog.equipment) { const o = el("option", m.name); o.value = m.id; eqs.append(o); }
    f.elements.start.value = `${bk.date}T09:00`; $("#bkformerr").textContent = ""; dlg("bkdialog").showModal();
  });
  $("#bkcancel").addEventListener("click", () => dlg("bkdialog").close());
  $("#bkform").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target; const [d, t] = f.elements.start.value.split("T"); const svc = catalog.services.find((s) => s.id === f.elements.serviceId.value);
    const start = zonedToIso(d, t, tz), eq = catalog.equipment.find((x) => x.id === f.elements.equipmentId.value); const end = new Date(Date.parse(start) + 30 * 60000).toISOString();
    void svc; void eq;
    try { await api("POST", "/v1/bookings", { serviceId: f.elements.serviceId.value, patientKey: f.elements.patientKey.value.trim(), equipmentId: f.elements.equipmentId.value, start, end, ...(f.elements.referralId.value ? { referralId: f.elements.referralId.value.trim() } : {}) }, { "idempotency-key": crypto.randomUUID() }); dlg("bkdialog").close(); toast(tr("done")); bk.date = d; await calendar(); }
    catch (err) { $("#bkformerr").textContent = errText(err); }
  });

  // ---------------- Technician ----------------
  /** Safety screening form: every required question answered (yes, no or unknown) and a clinician's decision with a reason. The server decides whether this
   *  clinician may clear it (flags and gaps need a radiologist or screening clinician); nothing is cleared automatically. */
  function screenForm(r, call) {
    const f = el("form", undefined, "stack"); f.id = `screen-${r.id}`; f.setAttribute("aria-label", tr("screening"));
    for (const q of r.required_questions ?? []) {
      const lab = el("label", tr("q_" + q) === "q_" + q ? q.replace(/_/g, " ") : tr("q_" + q)); const sel = el("select"); sel.name = q;
      for (const v of ["UNKNOWN", "NO", "YES"]) { const o = el("option", tr("ans_" + v)); o.value = v; sel.append(o); }
      lab.append(sel); f.append(lab);
    }
    const dl = el("label", tr("screenDecision")); const ds = el("select"); ds.name = "decision";
    for (const v of ["CLEARED", "CLEARED_WITH_CONDITIONS", "NOT_CLEARED"]) { const o = el("option", tr("dec_" + v)); o.value = v; ds.append(o); }
    dl.append(ds); const rl = el("label", tr("reason")); const ri = el("input"); ri.name = "reason"; ri.required = true; ri.minLength = 3; rl.append(ri);
    const go = el("button", tr("saveScreening"), "primary"); go.type = "submit";
    f.append(dl, rl, go);
    // R05: contrast safety facts for a modality that can take contrast (the server stops; a radiologist decides)
    const cf = (r.required_questions ?? []).includes("contrast_allergy") && quality ? quality.contrastFields(f) : null;
    f.addEventListener("submit", (e) => { e.preventDefault(); const answers = Object.fromEntries((r.required_questions ?? []).map((q) => [q, f.elements[q].value]));
      const contrast = cf?.read();
      call("screen", { answers, decision: { decision: ds.value, reason: ri.value.trim() }, ...(contrast ? { contrast } : {}) }, tr("screeningDone"))(go); });
    return f;
  }
  let techSeq = 0;
  async function tech() {
    const seq = ++techSeq; // a slower, older load never overwrites a newer one
    const box = $("#techlist"), status = $("#techstatus");
    if (!(await loadMe())) { if (seq === techSeq) status.textContent = tr("needSignin"); return; }
    let rows; try { rows = await api("GET", "/v1/worklists/technician"); } catch (e) { if (seq === techSeq) status.textContent = errText(e); return; }
    if (seq !== techSeq) return;
    box.replaceChildren(); status.textContent = "";
    if (!rows.length) { showEmpty(box, "emptyTech", "emptyTechHint"); return; }
    status.textContent = `${rows.length} ${tr("examsCount")}`;
    for (const r of rows) {
      const it = el("div", undefined, "item"); const head = el("div", undefined, "meta"); if (r.patient_name) head.append(el("strong", r.patient_name)); head.append(el("span", r.accession, "mono"), el("span", r.modality)); if (r.starts_at) head.append(el("span", `${tr("booked")} ${when(r.starts_at)}`)); head.append(tag(r.state)); it.append(head);
      const row = el("div", undefined, "row"); const call = (path, body, ok) => guard(async () => { await api("POST", `/v1/exams/${encodeURIComponent(r.id)}/${path}`, body); toast(ok ?? tr("done")); await tech(); });
      // pre-exam steps: identity at the machine, safety screening (a clinician decides), placing on the booked machine
      if (r.state === "AWAITING_SCREENING" && !r.identity_confirmed) row.append(btn("idChecked", guard(async () => { const x = await api("POST", `/v1/exams/${encodeURIComponent(r.id)}/identity`, { proof: { method: "ID_SIGHTED" } }); toast(x.confirmed ? tr("idCheckedDone") : tr("idHoldNote"), !x.confirmed); await tech(); }), "primary"));
      if (r.state === "IDENTITY_HOLD") it.append(el("p", tr("idHoldNote"), "hint"));
      if (["AWAITING_SCREENING", "SCREENING_HOLD"].includes(r.state) && r.identity_confirmed) row.append(btn("screening", () => { const f = screenForm(r, call); row.replaceWith(f); f.querySelector("select")?.focus(); }, "primary"));
      if (r.state === "SCREENED") row.append(btn("placeOnMachine", call("schedule", { equipmentId: r.booked_equipment_id }), "primary"));
      if (r.state === "SCHEDULED_ON_EQUIPMENT") row.append(btn("startExam", call("start"), "primary"));
      if (r.state === "IN_PROGRESS") { row.append(btn("acqDone", call("acquisition", { outcome: "COMPLETE" }), "primary"), btn("acqIncomplete", call("acquisition", { outcome: "INCOMPLETE" }), "ghost")); }
      if (r.state === "IMAGES_RECEIVED") row.append(btn("qcPass", call("qc", { pass: true }), "primary"), btn("qcFail", guard(async () => { if (!(await ask({ title: "cfQcFail", body: "cfQcFailBody", confirmKey: "qcFail" }))) return; await call("qc", { pass: false })(); }), "danger"));
      if (r.state === "INCOMPLETE") row.append(btn("repeat", guard(async () => { const why = await ask({ title: "cfRepeat", body: "cfRepeatBody", confirmKey: "repeat", danger: false, reason: true }); if (!why) return; await api("POST", `/v1/exams/${encodeURIComponent(r.id)}/repeat`, { reason: why }); toast(tr("done")); await tech(); }), "primary"));
      if (r.state === "ACQUIRED") row.append(uploadButton(r), btn("findInArchive", call("pacs/sync", undefined), "ghost"));
      if (r.state === "TRANSFER_FAILED") row.append(btn("retryTransfer", call("retry-transfer"), "primary"), uploadButton(r));
      if (r.state === "STUDY_HOLD") { it.append(el("p", tr("studyHoldNote"), "hint")); row.append(btn("studyCheckAgain", call("pacs/sync", undefined), "primary"), btn("studyReview", guard(async () => reviewStudy(r, it)), "ghost")); }
      if (["ACQUIRED", "IMAGES_RECEIVED", "QC_PASSED"].includes(r.state)) row.append(btn("viewImages", guard(async () => { const v = await api("POST", `/v1/exams/${encodeURIComponent(r.id)}/viewer-launch`); window.open(v.url, "_blank", "noopener,noreferrer"); }), "ghost"));
      it.append(row); box.append(it);
    }
  }
  /** A held examination: what the archive has under its accession, and the way to set a wrong study aside. */
  async function reviewStudy(r, host) {
    const x = await api("GET", `/v1/exams/${encodeURIComponent(r.id)}/study/candidates`);
    const list = el("ul", undefined, "studylist"); list.dataset.review = r.id;
    for (const s of x.studies) {
      const li = el("li"); li.append(el("span", s.studyInstanceUid, "mono"), el("span", `${s.modality} · ${s.instanceCount} ${tr("studyImages")}`), el("span", tr(s.patientMatches ? "studyPatientOk" : "studyPatientMismatch"), `tag ${s.patientMatches ? "ok" : "bad"}`));
      if (s.rejected) li.append(el("span", tr("studySetAsideDone"), "hint"));
      else li.append(btn("studySetAside", guard(async () => { const why = await ask({ title: "studySetAside", body: "studySetAsideBody", confirmKey: "studySetAside", danger: true, reason: true }); if (!why) return; await api("POST", `/v1/exams/${encodeURIComponent(r.id)}/study/reject`, { studyInstanceUid: s.studyInstanceUid, reason: why }); toast(tr("done")); await tech(); }), "ghost"));
      list.append(li);
    }
    host.querySelector("[data-review]")?.remove(); host.append(list);
  }
  async function unmatched() {
    const box = $("#unmatchedlist"); if (!box) return;
    const x = await api("GET", "/v1/studies/unmatched");
    box.replaceChildren(el("p", tr("studyUnmatchedHint"), "hint"));
    if (!x.supported) return void box.append(el("p", tr("studyUnmatchedUnsupported"), "hint"));
    if (!x.studies.length) return void box.append(el("p", tr("studyUnmatchedNone"), "hint"));
    for (const s of x.studies) { const it = el("div", undefined, "item meta"); it.append(el("span", s.accessionNumber ?? tr("studyNoAccession"), "mono"), el("span", s.patientKey, "mono"), el("span", `${s.modality} · ${s.instanceCount} ${tr("studyImages")}`)); box.append(it); }
  }
  $("#unmatchedbtn")?.addEventListener("click", guard(unmatched));
  /** Manual upload (sites without machine integration, or an archive outage): the file goes to the archive like a machine-sent study. */
  function uploadButton(r) {
    const lab = el("label", undefined, "btn ghost file"); const span = el("span", tr("uploadImages")); const inp = el("input"); inp.type = "file"; inp.accept = ".dcm,application/dicom,application/pdf,image/jpeg,image/png"; inp.className = "sr";
    inp.setAttribute("aria-describedby", `uph-${r.id}`); lab.append(span, inp); const hint = el("span", tr("uploadImagesHint"), "sr"); hint.id = `uph-${r.id}`; lab.append(hint);
    inp.addEventListener("change", guard(async () => {
      const file = inp.files?.[0]; if (!file) return; span.textContent = tr("uploading");
      try { const bytes = new Uint8Array(await file.arrayBuffer()); const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
        let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        await api("POST", `/v1/exams/${encodeURIComponent(r.id)}/upload`, { base64: btoa(bin), sha256: hash }); toast(tr("uploaded")); await tech(); }
      finally { span.textContent = tr("uploadImages"); inp.value = ""; }
    }));
    return lab;
  }
  $("#techrefresh").addEventListener("click", tech);
  $("#radrefresh").addEventListener("click", rad); // was never wired: the radiologist's Refresh did nothing

  // ---------------- Reporting ----------------
  const rep = { id: null, version: null, state: null };
  let radSeq = 0;
  async function rad() {
    const seq = ++radSeq; // a slower, older load never overwrites a newer one
    const box = $("#radlist"), peer = $("#peerlist"), status = $("#radstatus");
    if (!(await loadMe())) { if (seq === radSeq) status.textContent = tr("needSignin"); return; }
    try {
      const [mine, ready, queue] = await Promise.all([api("GET", "/v1/worklists/radiologist"), api("GET", "/v1/exams?state=QC_PASSED"), can("radiology.sign") ? api("GET", "/v1/reviews/queue") : Promise.resolve([])]);
      if (seq !== radSeq) return;
      box.replaceChildren(); peer.replaceChildren(); status.textContent = "";
      for (const x of ready.filter((e) => !e.report_id)) { const it = el("div", undefined, "item"); const h = el("div", undefined, "meta"); h.append(el("strong", x.accession, "mono"), el("span", x.modality), el("span", x.patient_name ?? ""), el("span", tr("readyToReport"), "tag info")); it.append(h); if (can("radiology.report")) it.append(btn("startReport", guard(async () => { const r = await api("POST", `/v1/exams/${encodeURIComponent(x.id)}/report`, { radiologistId: me.userId }); await rad(); await openReport(r.reportId); }), "primary")); box.append(it); }
      for (const r of mine) box.append(reportItem(r, false));
      for (const r of queue) peer.append(reportItem({ report_id: r.report_id, accession: r.accession, modality: r.modality, state: "IN_REVIEW" }, true));
      if (!box.children.length) showEmpty(box, "emptyRad", "emptyRadHint"); if (!peer.children.length) empty(peer, "nothingToReview");
    } catch (e) { if (seq === radSeq) status.textContent = errText(e); }
  }
  function reportItem(r, review) {
    const it = el("button", undefined, `item${rep.id === r.report_id ? " sel" : ""}`); it.type = "button"; it.setAttribute("aria-pressed", String(rep.id === r.report_id));
    const h = el("span", undefined, "meta"); h.append(el("strong", r.accession, "mono"), el("span", r.modality), tag(r.state)); it.append(h);
    it.addEventListener("click", () => void openReport(r.report_id, review)); return it;
  }
  async function openReport(id, review = false) {
    $("#rederr").textContent = "";
    let r; try { r = await api("GET", `/v1/reports/${encodeURIComponent(id)}`); } catch (e) { fail(e); return; }
    const v = r.versions.find((x) => x.versionNo === r.currentVersion); rep.id = id; rep.version = v.versionNo; rep.state = v.state; rep.review = review;
    $("#radeditor").hidden = false; const f = $("#radform"); f.elements.id.value = id;
    f.elements.technique.value = v.content.technique ?? ""; f.elements.content.value = v.content.findings ?? ""; f.elements.impression.value = v.content.impression ?? ""; f.elements.language.value = v.content.language ?? "en";
    $("#restate").textContent = state(v.state); $("#restate").className = `tag ${tone(v.state)}`;
    const order = ["DRAFT", "SIGNED", "RELEASED"]; const at = order.indexOf(v.state === "IN_REVIEW" ? "DRAFT" : v.state === "SUPERSEDED" ? "RELEASED" : v.state);
    for (const li of document.querySelectorAll("#restepper li")) { const i = order.indexOf(li.dataset.step); li.className = i < at ? "done" : i === at ? "current" : ""; if (i === at) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current"); } $("#reinfo").textContent = `${tr("version")} ${v.versionNo}${v.kind !== "ORIGINAL" ? ` · ${v.kind === "ADDENDUM" ? tr("addendum") : tr("amendment")}` : ""}`;
    quality?.setStructured(f, v.content.structured); void quality?.loadPriors(r.examId);
    const editable = v.state === "DRAFT" && !review; for (const x of f.querySelectorAll("textarea,select[name=language],#restruct select")) x.disabled = !editable;
    if (editable) quality?.fillCategories(f, v.content.structured?.category);
    $("#tplselect").disabled = !editable; $("#tplserver").disabled = !editable;
    const set = (sel, on) => { const b = f.querySelector(sel) ?? $(sel); if (b) b.hidden = !on; };
    f.querySelector("button[type=submit]").hidden = !editable; set("[data-act2=review]", editable); set("[data-act2=sign]", !review && ["DRAFT", "IN_REVIEW"].includes(v.state)); set("[data-act2=release]", !review && v.state === "SIGNED");
    $("#reshare").hidden = v.state !== "RELEASED"; $("#redoc").hidden = !["RELEASED", "SUPERSEDED"].includes(v.state); $("#reamend").hidden = !["RELEASED", "SIGNED"].includes(v.state) || review; $("#recrit").hidden = review;
    const extra = $("#reextra"); extra.replaceChildren();
    if (review) { const c = el("textarea"); c.rows = 2; c.setAttribute("aria-label", tr("comment")); extra.append(c, el("div", undefined, "row")); const row = extra.lastChild;
      row.append(btn("approve", guard(async () => { await api("POST", `/v1/reports/${encodeURIComponent(id)}/review`, { decision: "APPROVED", comment: c.value }); toast(tr("done")); $("#radeditor").hidden = true; await rad(); }), "primary"), btn("returnDraft", guard(async () => { await api("POST", `/v1/reports/${encodeURIComponent(id)}/review`, { decision: "RETURNED", comment: c.value }); toast(tr("done")); $("#radeditor").hidden = true; await rad(); }), "danger")); }
    await fillServerTemplates(); await rad_marks();
  }
  async function rad_marks() { for (const b of document.querySelectorAll("#radlist .item,#peerlist .item")) b.classList.toggle("sel", false); }
  async function fillServerTemplates() {
    const sel = $("#tplserver"); const keep = sel.value; sel.replaceChildren(); const none = el("option", tr("tplNone")); none.value = ""; sel.append(none);
    try { for (const t of await api("GET", "/v1/templates")) { const o = el("option", `${nameOf(t, getLang())} · ${t.modality} · ${t.language.toUpperCase()}`); o.value = t.id; sel.append(o); } } catch { /* optional */ }
    sel.value = keep;
  }
  $("#tplserver").addEventListener("change", async (e) => { if (!e.target.value || !rep.id) return; try { const r = await api("POST", `/v1/reports/${encodeURIComponent(rep.id)}/apply-template`, { templateId: e.target.value }); const f = $("#radform"); f.elements.technique.value = r.content.technique; f.elements.content.value = r.content.findings; f.elements.impression.value = r.content.impression; f.elements.language.value = r.content.language; toast(tr("templateApplied")); } catch (err) { $("#rederr").textContent = errText(err); } e.target.value = ""; });
  $("#radform").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target; $("#rederr").textContent = "";
    try { await api("PUT", `/v1/reports/${encodeURIComponent(rep.id)}/draft`, { content: { language: f.elements.language.value, technique: f.elements.technique.value, findings: f.elements.content.value, impression: f.elements.impression.value, structured: quality?.structuredOf(f) }, aiAssisted: false }); toast(tr("saved")); } catch (err) { $("#rederr").textContent = errText(err); }
  });
  const reportCall = (path, after) => guard(async () => { $("#rederr").textContent = ""; try { if (rep.state === "DRAFT" && !rep.review) { const f = $("#radform"); await api("PUT", `/v1/reports/${encodeURIComponent(rep.id)}/draft`, { content: { language: f.elements.language.value, technique: f.elements.technique.value, findings: f.elements.content.value, impression: f.elements.impression.value, structured: quality?.structuredOf(f) }, aiAssisted: false }); } await api("POST", `/v1/reports/${encodeURIComponent(rep.id)}/${path}`); toast(tr("done")); await openReport(rep.id); await rad(); after?.(); } catch (e) { $("#rederr").textContent = errText(e); } });
  const ASK = { sign: ["cfSign", "cfSignBody"], release: ["cfRelease", "cfReleaseBody"] };
  for (const b of document.querySelectorAll("[data-act2]")) b.addEventListener("click", async () => { const c = ASK[b.dataset.act2]; if (c && !(await ask({ title: c[0], body: c[1], confirmKey: b.dataset.act2, danger: false }))) return; await reportCall({ review: "submit-review", sign: "sign", release: "release" }[b.dataset.act2])(b); });
  async function launchViewer() {
    const x = await api("GET", `/v1/reports/${encodeURIComponent(rep.id)}`); void x;
    const ex = await api("GET", "/v1/exams?state=QC_PASSED");
    const row = ex.find((e) => e.report_id === rep.id);
    if (!row) throw Object.assign(new Error("none"), { data: { error: "NO_STUDY" } });
    const v = await api("POST", `/v1/exams/${encodeURIComponent(row.id)}/viewer-launch`);
    // R08 founder 8 Dec 2026: disallow iframe; new tab / external app only.
    window.open(v.url, "_blank", "noopener,noreferrer");
  }
  $("#reviewer").addEventListener("click", guard(() => launchViewer()));
  async function showDocument(path) { const r = await api("GET", path); const box = $("#docbox"); box.replaceChildren(renderDocument(r.document, el)); dlg("docdialog").showModal(); }
  $("#redoc").addEventListener("click", guard(() => showDocument(`/v1/reports/${encodeURIComponent(rep.id)}/document`)));
  $("#docclose").addEventListener("click", () => dlg("docdialog").close()); $("#docprint").addEventListener("click", () => window.print());
  $("#reamend").addEventListener("click", () => { $("#amenderr").textContent = ""; dlg("amenddialog").showModal(); });
  $("#amendcancel").addEventListener("click", () => dlg("amenddialog").close());
  $("#amendform").addEventListener("submit", async (e) => { e.preventDefault(); const f = e.target; try { await api("POST", `/v1/reports/${encodeURIComponent(rep.id)}/amend`, { kind: f.elements.kind.value, reason: f.elements.reason.value }); dlg("amenddialog").close(); f.reset(); toast(tr("done")); await openReport(rep.id); await rad(); } catch (err) { $("#amenderr").textContent = errText(err); } });
  $("#recrit").addEventListener("click", () => { $("#criterr").textContent = ""; dlg("critdialog").showModal(); }); $("#critcancel").addEventListener("click", () => dlg("critdialog").close());
  $("#critform").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target; const ch = [...f.querySelectorAll("input[name=ch]:checked")].map((x) => x.value);
    try { const r = await api("POST", `/v1/reports/${encodeURIComponent(rep.id)}/critical`, { description: f.elements.description.value, responsibleClinicianId: f.elements.responsible.value.trim(), channels: ch, chain: [{ level: 1, recipientUserId: f.elements.escalate.value.trim() || f.elements.responsible.value.trim(), ackWithinMinutes: Number(f.elements.minutes.value) || 15 }] }); dlg("critdialog").close(); f.reset(); toast(r.deliveryFailures.length ? `${tr("critSentPartly")}: ${r.deliveryFailures.join(", ")}` : tr("critSent"), r.deliveryFailures.length > 0); }
    catch (err) { $("#criterr").textContent = errText(err); }
  });
  $("#reshare").addEventListener("click", async () => { $("#sharerr").textContent = ""; $("#shareout").replaceChildren(); dlg("sharedialog").showModal(); await listShares(); });
  $("#sharecancel").addEventListener("click", () => dlg("sharedialog").close());
  async function listShares() {
    const ul = $("#sharelist"); ul.replaceChildren(); try { const rows = await api("GET", `/v1/reports/${encodeURIComponent(rep.id)}/shares`);
      if (!rows.length) ul.append(el("li", tr("noShares")));
      for (const s of rows) { const li = el("li", undefined, "cand"); li.append(el("span", tr("aud_" + s.audience)), el("span", `${tr("expires")} ${when(s.expires_at)}`, "mono"), el("span", `${s.access_count} ${tr("opens")}`)); if (s.revoked_at) li.append(el("span", tr("revoked"), "tag bad")); else li.append(btn("revoke", guard(async () => { if (!(await ask({ title: "cfRevoke", body: "cfRevokeBody", confirmKey: "revoke" }))) return; await api("POST", `/v1/shares/${encodeURIComponent(s.id)}/revoke`); await listShares(); }), "danger")); ul.append(li); } } catch (e) { $("#sharerr").textContent = errText(e); }
  }
  $("#shareform").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target; $("#sharerr").textContent = "";
    try { const r = await api("POST", `/v1/reports/${encodeURIComponent(rep.id)}/shares`, { audience: f.elements.audience.value, basis: f.elements.basis.value, consentBy: f.elements.consentBy.value, expiresInHours: Number(f.elements.hours.value) || 72 });
      const url = `${location.origin}/app/shared.html#${r.token}`; const out = $("#shareout"); out.replaceChildren(el("p", tr("shareOnce"), "hint")); const inp = el("input"); inp.readOnly = true; inp.value = url; inp.dir = "ltr"; inp.setAttribute("aria-label", tr("shareLink")); out.append(inp); inp.select(); await listShares(); }
    catch (err) { $("#sharerr").textContent = errText(err); }
  });

  // ---------------- Critical results ----------------
  async function critical() {
    const box = $("#critlist"); box.replaceChildren(); if (!(await loadMe())) { empty(box, "needSignin"); return; }
    let rows; try { rows = await api("GET", "/v1/critical"); } catch (e) { box.append(el("p", errText(e), "err")); return; }
    if (!rows.length) { showEmpty(box, "emptyCritical", "emptyCriticalHint"); return; }
    for (const c of rows) {
      const it = el("div", undefined, "item"); const h = el("div", undefined, "meta"); h.append(el("strong", c.accession, "mono"), el("span", when(c.raised_at)), el("span", c.acknowledged ? tr("acknowledged") : tr("unacknowledged"), `tag ${c.acknowledged ? "ok" : "bad"}`));
      if (c.level) h.append(el("span", `${tr("level")} ${c.level}`, "tag warn")); if (c.manual_fallback) h.append(el("span", tr("critPhone"), "tag bad")); it.append(h, el("p", c.description));
      if (!c.acknowledged) it.append(btn("acknowledge", guard(async () => { await api("POST", `/v1/critical/${encodeURIComponent(c.id)}/acknowledge`); toast(tr("done")); await critical(); }), "primary"));
      box.append(it);
    }
  }
  $("#critrefresh").addEventListener("click", critical);

  // ---------------- Billing ----------------
  // refunds waiting for a second person (from the accounting cut-over); after approval the refund is made from the booking
  async function refundRequests() {
    let box = $("#rrbox"); if (!box) { box = el("div", undefined, "stack"); box.id = "rrbox"; $("#billstatus").before(box); }
    box.replaceChildren(); if (!can("radiology.finance.view")) return;
    let rows; try { rows = await api("GET", "/v1/refund-requests"); } catch { return; }
    if (!rows.length) return;
    box.append(el("h3", tr("rrTitle")), ...rows.map((r) => {
      const row = el("div", undefined, "row item"); row.append(el("span", `${money(r.amountMinor)} · ${r.reason}`, "grow"));
      row.append(r.approved ? el("span", tr("rrApproved"), "tag ok") : r.mine ? el("span", tr("rrWaiting"), "tag warn") : btn("rrApprove", guard(async () => { await api("POST", `/v1/refund-requests/${encodeURIComponent(r.id)}/approve`, {}); await refundRequests(); }), "primary"));
      return row;
    }));
  }
  async function billing() {
    const out = $("#billout"), status = $("#billstatus"); out.replaceChildren(); status.textContent = "";
    if (!(await loadMe())) { status.textContent = tr("needSignin"); return; }
    await refundRequests();
    let rows; try { rows = await api("GET", `/v1/billing/charges${$("#billfilter").value ? `?status=${$("#billfilter").value}` : ""}`); } catch (e) { status.textContent = errText(e); return; }
    if (!rows.length) { showEmpty(out, "emptyBilling", "emptyBillingHint"); return; }
    const t = el("table", undefined, "grid"), thead = el("thead"), hr = el("tr"); for (const k of ["date", "service", "amount", "stateCol", "actions"]) { const th = el("th", tr(k)); th.scope = "col"; hr.append(th); } thead.append(hr); t.append(thead);
    const tb = el("tbody");
    for (const c of rows) { const tr_ = el("tr"); tr_.append(el("td", when(c.created_at)), el("td", `${c.code} · ${c.description}`), el("td", money(c.amount_minor), "mono")); const st = el("td"); st.append(el("span", state(c.status), `tag ${c.status === "VOIDED" ? "bad" : c.status === "INVOICED" ? "ok" : "info"}`)); tr_.append(st);
      const act = el("td"); if (c.status === "CAPTURED") { act.append(btn("invoice", guard(async () => { const r = await api("POST", "/v1/billing/invoices", { bookingId: c.booking_id }); toast(`${tr("invoiceNo")} ${r.number}`); await billing(); }), "primary"), document.createTextNode(" "), btn("void", guard(async () => { const why = await ask({ title: "cfVoid", body: "cfVoidBody", confirmKey: "void", reason: true }); if (!why) return; await api("POST", `/v1/billing/charges/${encodeURIComponent(c.id)}/void`, { reason: why }); await billing(); }), "danger")); } tr_.append(act); tb.append(tr_); }
    t.append(tb); out.append(t);
  }
  // ---------------- Financial intelligence and command center ----------------
  const metricValue = (m, v = m.value) => v === null ? tr("fiUnknown") : m.unit === "money_minor" ? money(v) : m.unit === "percent_bps" ? `${(v / 100).toFixed(1)}%` : String(v);
  const fiKey = (id) => id.replace(/\./g, "_");
  async function drill(id, q) {
    const box = $("#firows"); const x = await api("GET", `/v1/finance/intelligence/${id}${q}`);
    box.hidden = false;
    if (!x.rows.length) return void box.replaceChildren(el("p", tr("fiNoRows"), "hint"));
    const cols = Object.keys(x.rows[0]), table = el("table"), head = el("tr"), body = el("tbody"), thead = el("thead");
    for (const c of cols) { const th = el("th", c); th.scope = "col"; th.dir = "ltr"; head.append(th); }
    for (const row of x.rows.slice(0, 200)) { const line = el("tr"); for (const c of cols) { const td = el("td", row[c] === null ? tr("fiUnknown") : c === "amount_minor" ? money(row[c]) : String(row[c])); td.dir = "auto"; line.append(td); } body.append(line); }
    thead.append(head); table.append(el("caption", tr("fi_" + fiKey(id))), thead, body); box.replaceChildren(table);
  }
  async function intelligence() {
    const out = $("#fiout"); if (!out || !can("radiology.finance.view")) return;
    const to = $("#fito"), from = $("#fifrom"); to.value ||= ymd(new Date()); from.value ||= `${to.value.slice(0, 8)}01`;
    const q = `?from=${from.value}&to=${to.value}`;
    let x; try { x = await api("GET", `/v1/finance/intelligence${q}`); } catch (e) { out.replaceChildren(el("p", errText(e), "hint")); return; }
    $("#firows").hidden = true;
    const grid = el("div", undefined, "fitiles");
    for (const m of x.metrics) {
      const card = el("article", undefined, "kpi");
      card.append(el("span", tr("fi_" + fiKey(m.id))), el("b", metricValue(m)), el("small", `${tr("fiKind_" + m.kind)} · ${tr("fiHow_" + fiKey(m.id))}`, "hint"));
      if (m.value === null && m.knownPartMinor !== undefined) card.append(el("small", `${tr("fiKnownPart")}: ${money(m.knownPartMinor)}`, "hint"));
      card.append(el("small", `${tr("fiSource")}: ${m.source} · ${tr("fiNewest")}: ${m.freshness ? when(m.freshness) : tr("fiUnknown")} · ${tr("fiCoverage")} ${m.coverage.known}/${m.coverage.total}`, "hint"));
      if (x.drilldowns.includes(m.id)) card.append(btn("fiDetails", guard(() => drill(m.id, q)), "ghost"));
      grid.append(card);
    }
    out.replaceChildren(grid);
  }
  // The shared Financial Intelligence view (@kiorly/engines), the same blocks in every product. Hidden while its flag is off. Read only here.
  // the briefing as it would read (nothing is sent) and a what-if estimate over the period's records (nothing changes)
  async function briefingCard(ar, card) {
    const c = card(tr("plBriefing"), true), body = el("div"), pick = el("select"); pick.setAttribute("aria-label", tr("plCadence"));
    for (const v of ["daily", "weekly"]) { const o = el("option", tr(`pl_${v}`)); o.value = v; pick.append(o); }
    const load = async () => { try { const b = await api("GET", `/v1/fi/briefing?cadence=${pick.value}&locale=${legacy(getLang())}`); body.dir = b.dir; body.replaceChildren(el("p", b.headline), ...b.lines.map((l) => el("p", l, "hint"))); } catch (e) { body.replaceChildren(el("p", errText(e), "hint")); } };
    pick.addEventListener("change", () => void load()); c.append(pick, body, el("p", tr("plNotSent"), "hint")); await load(); return c;
  }
  function whatIfCard(card) {
    const c = card(tr("plWhatIf"), true), form = el("form", undefined, "row"), result = el("div"); result.setAttribute("role", "status");
    const type = el("select"); type.setAttribute("aria-label", tr("plType"));
    for (const v of ["PRICE", "STAFFING", "HOURS", "EQUIPMENT"]) { const o = el("option", tr(`plt_${v}`)); o.value = v; type.append(o); }
    const field = (key) => { const l = el("label", undefined, "inline"), i = el("input"); i.inputMode = "decimal"; i.dir = "ltr"; l.append(el("span", tr(key)), i); return { l, i }; };
    const price = field("plPrice"), cap = field("plCapacityDelta"), cost = field("plCostDelta"), capacity = field("plCapacity"), fixed = field("plFixed"), noShow = field("plNoShow");
    const show = () => { const p = type.value === "PRICE"; price.l.hidden = !p; cap.l.hidden = cost.l.hidden = p; }; type.addEventListener("change", show); show();
    const months = el("select"); months.setAttribute("aria-label", tr("plMonths"));
    for (const v of ["", "3", "6", "12"]) { const o = el("option", v ? `${tr("plMonths")}: ${v}` : tr("plMonths")); o.value = v; months.append(o); }
    const go = el("button", tr("plRun")); go.type = "submit"; form.append(type, price.l, cap.l, cost.l, capacity.l, fixed.l, noShow.l, months, go);
    form.addEventListener("submit", guard(async (ev) => {
      ev.preventDefault();
      const minor = (v) => Math.round(Number(v) * 100);
      const change = type.value === "PRICE" ? { type: type.value, priceMinor: minor(price.i.value) } : { type: type.value, capacityDeltaUnits: Math.round(Number(cap.i.value)), costDeltaMinor: minor(cost.i.value) };
      const assumptions = { ...(capacity.i.value ? { capacityUnits: Math.round(Number(capacity.i.value)) } : {}), ...(fixed.i.value ? { fixedCostMinor: minor(fixed.i.value) } : {}), ...(noShow.i.value ? { noShowBps: Math.round(Number(noShow.i.value) * 100) } : {}) };
      const from = $("#fifrom").value, to = $("#fito").value;
      const r = await api("POST", `/v1/fi/simulate?from=${from}&to=${to}`, { change, assumptions, ...(months.value ? { periods: Number(months.value) } : {}) });
      const margin = (v) => (v === null ? "—" : money(v));
      const ahead = r.projection ? [...r.projection.periods.map((p) => el("p", `${p.month} · ${p.demandUnits ?? "—"} · ${margin(p.baselineMarginMinor)} → ${margin(p.scenarioMarginMinor)}`)),
        el("p", `${tr(`pls_${r.projection.seasonality}`)} ${r.projection.backtest ? `${tr("plBacktest")} ${Math.round(r.projection.backtest.meanAbsErrorBps / 100)}% (${r.projection.backtest.months})` : tr("plNoBacktest")}`, "hint")] : [];
      const notes = el("div", undefined, "hint"); notes.dir = "ltr"; notes.append(...[...r.assumptions, ...r.limitations].map((t) => el("p", t)));
      result.replaceChildren(el("p", r.status === "OK" ? `${tr("plMargin")}: ${money(r.baseline.marginMinor)} → ${money(r.scenario.marginMinor)} (${money(r.deltaMarginMinor)})` : `${tr("plMissing")}: ${r.missing.join(", ")}`), ...ahead, notes);
    }));
    c.append(form, result); return c;
  }
  // booked revenue less what was used, and less reading fee and equipment cost where the centre set its rates; a dash means not recorded
  function profitCard(card) {
    const c = card(tr("plProfit"), true), pick = el("select"), body = el("div"); pick.setAttribute("aria-label", tr("plBy"));
    for (const v of ["examination", "branch", "payer"]) { const o = el("option", tr(`plby_${v}`)); o.value = v; pick.append(o); }
    const amount = (v) => (v === null ? "—" : money(v));
    const load = async () => {
      try {
        const x = await api("GET", `/v1/finance/profitability?by=${pick.value}&from=${$("#fifrom").value}&to=${$("#fito").value}`);
        body.replaceChildren(...x.rows.slice(0, 20).map((r) => el("p", `${r.name}: ${money(r.revenueMinor)} · ${tr("plConsumables")} ${amount(r.consumableCostMinor)} · ${tr("plReading")} ${amount(r.readingFeeMinor)} · ${tr("plEquipment")} ${amount(r.equipmentCostMinor)} · ${tr("plContribution")} ${amount(r.contributionMinor)}`, "hint")));
      } catch (e) { body.replaceChildren(el("p", errText(e), "hint")); }
    };
    pick.addEventListener("change", () => void load()); c.append(pick, body); void load();
    if (can("radiology.admin")) c.append(costRates(() => load()));
    return c;
  }
  // one rate per performed examination for every modality; per-modality rates are set through the configuration API
  function costRates(done) {
    const form = el("form", undefined, "row"), field = (key) => { const l = el("label", undefined, "inline"), i = el("input"); i.inputMode = "decimal"; i.dir = "ltr"; l.append(el("span", tr(key)), i); return { l, i }; };
    const reading = field("plReadingRate"), machine = field("plEquipmentRate"), down = field("plDowntimeRate"), go = el("button", tr("plSaveRates")); go.type = "submit"; form.append(reading.l, machine.l, down.l, go);
    form.addEventListener("submit", guard(async (ev) => {
      ev.preventDefault();
      const table = (v) => (v.trim() === "" ? undefined : { default: Math.round(Number(v) * 100) });
      await api("PUT", "/v1/config/cost_inputs", { value: { readingFeeMinor: table(reading.i.value), equipmentCostMinor: table(machine.i.value), downtimeCostPerHourMinor: table(down.i.value) }, reason: "cost rates entered on the finance screen" });
      await done();
    }));
    return form;
  }
  async function sharedFinance() {
    const box = $("#sharedfi"), out = $("#sfout"); if (!box || !can("radiology.finance.view")) return;
    const ar = getLang() === "ar", from = $("#fifrom").value; const apiLoc = legacy(getLang());
    let x; try { x = await api("GET", `/v1/fi/command-center?locale=${apiLoc}${from ? `&from=${from}` : ""}`); }
    catch (e) { const off = ["FEATURE_DISABLED", "FORBIDDEN", "DEPARTMENT_FORBIDDEN"].includes(e?.data?.code); box.hidden = off; if (!off) out.replaceChildren(el("p", errText(e), "hint")); return; }
    box.hidden = false; box.dir = x.dir;
    const s = x.sections, num = new Intl.NumberFormat(intl(getLang(), "en-GB"));
    const refs = (list) => { const p = el("p", list.slice(0, 5).map((r) => `${r.sourceType}:${r.sourceId}`).join(", "), "hint"); p.dir = "ltr"; return p; };
    const card = (title, critical) => { const c = el("article", undefined, critical ? "kc-card kc-static" : "kc-card"); c.append(el("h4", title, "kc-label")); return c; };
    const board = el("div", undefined, "kc-board");
    for (const m of s.howIsBusiness) {
      const c = card(m.label), change = s.whatChanged.find((w) => w.id === m.id);
      c.append(el("b", m.valueMinor === null ? tr("sfUnavailable") : money(m.valueMinor), "kc-stat"));
      c.append(el("p", `${m.status === "OK" ? tr(`sfNature_${m.nature}`) : tr(`sfStatus_${m.status}`)} · ${tr("sfComplete")} ${num.format(m.completenessBps / 100)}%`, "hint"));
      if (change?.comparable && change.deltaMinor !== null) c.append(el("p", `${tr("sfChange")}: ${money(change.deltaMinor)}`, "hint"));
      const how = el("details", undefined, "hint"), formula = el("p", m.formula); formula.dir = "ltr";
      how.append(el("summary", tr("sfHow")), formula, el("p", `${m.from} / ${m.to} · ${m.freshAsOf ? when(m.freshAsOf) : "-"}`), refs(m.sources)); c.append(how); board.append(c);
    }
    const found = [["sfMoneyLost", s.moneyLost], ["sfWaste", s.waste], ["sfAttention", s.needsAttention]].map(([title, list]) => {
      const c = card(tr(title), true);
      if (!list.length) c.append(el("p", tr("sfNoneFound")));
      for (const f of list) { const text = ar ? f.ar : f; c.append(el("p", `${ar ? f.title.ar : f.title.en}${f.impact ? ` · ${money(f.impact.amountMinor)}` : ""}`), el("p", text.facts.join(" ")), el("p", `${tr("sfCauses")}: ${text.possibleCauses.join(" · ")}`), el("p", `${tr("sfSuggested")}: ${text.recommendedActions.join(" · ")}`), refs(f.evidence)); }
      return c;
    });
    const actions = card(tr("sfActions"), true);
    if (!s.actions.length) actions.append(el("p", tr("sfNoActions")));
    for (const a of s.actions) actions.append(el("p", `${a.ruleId} · ${tr(`sfState_${a.status}`)} · ${a.ownerRole}${a.dueAt ? ` · ${when(a.dueAt)}` : ""}`));
    out.replaceChildren(board, ...found, actions);
    if (x.notChecked.length) out.append(el("p", `${tr("sfNotChecked")}: ${x.notChecked.join(", ")}`, "hint"));
    out.append(await briefingCard(ar, card), whatIfCard(card), profitCard(card));
    enhanceCards();
  }
  // a person's own order and hidden tiles; safety tiles cannot be hidden
  function layoutEditor(box, tiles) {
    let host = $("#cclayout");
    if (!host) { host = el("details"); host.id = "cclayout"; box.after(host); }
    const open = host.open, hidden = tiles.filter((t) => t.hidden).map((t) => t.id), ids = tiles.map((t) => t.id);
    const save = (order, hide) => guard(async () => { await api("PUT", "/v1/command-center/layout", { order, hidden: hide }); await commandCenter(); });
    const swap = (at, by) => { const o = [...ids]; [o[at], o[at + by]] = [o[at + by], o[at]]; return save(o, hidden); };
    const rows = tiles.map((t, at) => {
      const row = el("div", undefined, "row item"); row.append(el("span", tr("cc_" + t.id), "grow"));
      const arrow = (sign, key, by) => { const b = btn(key, swap(at, by), "ghost"); b.textContent = sign; b.setAttribute("aria-label", `${tr(key)}: ${tr("cc_" + t.id)}`); b.disabled = !ids[at + by]; return b; };
      row.append(arrow("↑", "ccUp", -1), arrow("↓", "ccDown", 1), t.mandatory ? el("span", tr("ccAlways"), "tag") : btn(t.hidden ? "ccShow" : "ccHide", save(ids, t.hidden ? hidden.filter((x) => x !== t.id) : [...hidden, t.id]), "ghost"));
      return row;
    });
    host.replaceChildren(el("summary", tr("ccCustomize")), ...rows, btn("ccRestore", save([], []), "ghost"));
    host.open = open;
  }
  async function commandCenter() {
    const box = $("#cctiles"); if (!box || !can("radiology.view")) return;
    let x; try { x = await api("GET", "/v1/command-center"); } catch { box.replaceChildren(); return; }
    box.replaceChildren(...x.tiles.filter((t) => !t.hidden).map((t) => { const card = el("article", undefined, t.value && t.id !== "examsToday" ? "kpi alert" : "kpi"); card.append(el("span", tr("cc_" + t.id)), el("b", String(t.value))); return card; }));
    layoutEditor(box, x.tiles);
  }
  $("#firun").addEventListener("click", guard(async () => { await intelligence(); await sharedFinance(); }));

  $("#billrefresh").addEventListener("click", billing); $("#billfilter").addEventListener("change", billing);
  $("#billexport").addEventListener("click", guard(async () => { const res = await fetch("/v1/billing/export", { headers: { authorization: `Bearer ${tokenOf()}` } }); if (!res.ok) throw Object.assign(new Error("x"), { data: await res.json().catch(() => ({})) }); const blob = await res.blob(); const a = el("a"); a.href = URL.createObjectURL(blob); a.download = "charges.csv"; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }));
  const tokenOf = () => { try { return sessionStorage.getItem("rm_token") ?? ""; } catch { return ""; } };

  // ---------------- Configuration: templates, policy, machines, onboarding ----------------
  async function admin() {
    if (!(await loadMe())) return;
    const box = $("#tpladmin"); box.replaceChildren();
    $("#onbblock").hidden = me.role !== "KIORLY_ADMIN";
    try { const rows = await api("GET", "/v1/templates"); if (!rows.length) showEmpty(box, "emptyTemplates", "emptyTemplatesHint");
      for (const t of rows) { const it = el("div", undefined, "item"); const h = el("div", undefined, "meta"); h.append(el("strong", nameOf(t, getLang())), el("span", t.modality), el("span", t.language.toUpperCase(), "tag"), el("span", `v${t.version}`, "tag info"), el("span", t.active ? tr("active") : tr("inactive"), t.active ? "tag ok" : "tag")); it.append(h, btn(t.active ? "deactivate" : "activate", guard(async () => { if (t.active && !(await ask({ title: "cfDeactivate", body: "cfDeactivateBody", confirmKey: "deactivate" }))) return; await api("PUT", `/v1/templates/${encodeURIComponent(t.id)}`, { active: !t.active }); await admin(); }), "ghost")); box.append(it); } } catch (e) { box.append(el("p", errText(e), "err")); }
    try { const h = await api("GET", "/v1/config/release_policy/history"); const cur = h[h.length - 1]?.value ?? {}; const f = $("#polform"); f.elements.peerReviewRequired.checked = !!cur.peerReviewRequired; f.elements.releaseRequiresPayment.checked = !!cur.releaseRequiresPayment; f.elements.notifyPatient.checked = cur.notifyPatient !== false; f.elements.patientImages.checked = !!cur.patientImages; } catch { /* needs admin */ }
    await loadCatalog(); const ml = $("#machlist"); ml.replaceChildren();
    for (const m of catalog?.equipment ?? []) { const f = el("form", undefined, "row item"); f.addEventListener("submit", (e) => e.preventDefault()); const l = el("label", undefined, "grow"); l.append(el("span", `${m.name} · ${tr("aeTitle")}`)); const i = el("input"); i.value = m.ae_title ?? ""; i.dir = "ltr"; i.maxLength = 16; l.append(i); f.append(l, btn("saveSettings", guard(async () => { await api("PUT", `/v1/equipment/${encodeURIComponent(m.id)}/dicom`, { aeTitle: i.value }); toast(tr("saved")); }), "primary")); ml.append(f); }
    licences();
  }
  // facility licence evidence per branch (contracts 1.39.0), shown to Kiorly on the partner Facility; recorded, not verified
  function licences() {
    const box = $("#liclist"); box.replaceChildren(); const branches = catalog?.branches ?? [];
    if (!branches.length) { showEmpty(box, "noBranches"); return; }
    const today = ymd(new Date()), soon = ymd(new Date(Date.now() + 60 * 864e5));
    const badge = (d) => !d ? el("span", tr("licMissing"), "tag") : d < today ? el("span", tr("licExpired"), "tag bad") : d < soon ? el("span", tr("licExpiring"), "tag warn") : el("span", d, "tag ok");
    for (const b of branches) {
      const f = el("form", undefined, "stack card"); const h = el("div", undefined, "meta"); h.append(el("strong", b.name), badge(b.licence_valid_until), badge(b.radiation_licence_valid_until)); f.append(h);
      const field = (key, name, type, value) => { const l = el("label", undefined, "grow"); l.append(el("span", tr(key))); const i = el("input"); i.name = name; i.type = type; i.value = value ?? ""; i.dir = "ltr"; i.autocomplete = "off"; if (type === "text") { i.maxLength = 64; i.pattern = "[A-Za-z0-9 ./_\\-]{1,64}"; } l.append(i); return l; };
      const r1 = el("div", undefined, "row"); r1.append(field("licNo", "licenceNo", "text", b.licence_no), field("licUntil", "licenceValidUntil", "date", b.licence_valid_until));
      const r2 = el("div", undefined, "row"); r2.append(field("radNo", "radiationLicenceNo", "text", b.radiation_licence_no), field("radUntil", "radiationLicenceValidUntil", "date", b.radiation_licence_valid_until));
      const rl = el("label"); rl.append(el("span", tr("reason"))); const ri = el("input"); ri.name = "reason"; ri.required = true; ri.minLength = 3; rl.append(ri);
      const err = el("p", undefined, "err"); err.setAttribute("role", "alert"); const go = el("button", tr("licSave"), "primary"); go.type = "submit";
      f.append(r1, r2, rl, err, go);
      f.addEventListener("submit", async (e) => { e.preventDefault(); err.textContent = ""; const v = (n) => f.elements[n].value.trim() || null;
        try { await api("PUT", `/v1/branches/${encodeURIComponent(b.id)}/licences`, { licenceNo: v("licenceNo"), licenceValidUntil: v("licenceValidUntil"), radiationLicenceNo: v("radiationLicenceNo"), radiationLicenceValidUntil: v("radiationLicenceValidUntil"), reason: f.elements.reason.value }); toast(tr("saved")); await loadCatalog(); licences(); }
        catch (x) { err.textContent = errText(x); } });
      box.append(f);
    }
  }
  $("#tplform").addEventListener("submit", async (e) => { e.preventDefault(); const f = e.target; $("#tplerr").textContent = ""; try { await api("POST", "/v1/templates", Object.fromEntries(["modality", "language", "nameEn", "nameAr", "technique", "findings", "impression"].map((k) => [k, f.elements[k].value]))); f.reset(); toast(tr("saved")); await admin(); } catch (err) { $("#tplerr").textContent = errText(err); } });
  $("#polform").addEventListener("submit", async (e) => { e.preventDefault(); const f = e.target; $("#polerr").textContent = ""; try { await api("PUT", "/v1/config/release_policy", { value: { peerReviewRequired: f.elements.peerReviewRequired.checked, releaseRequiresPayment: f.elements.releaseRequiresPayment.checked, notifyPatient: f.elements.notifyPatient.checked, patientImages: f.elements.patientImages.checked }, reason: f.elements.reason.value }); toast(tr("saved")); f.elements.reason.value = ""; } catch (err) { $("#polerr").textContent = errText(err); } });
  $("#onbform").addEventListener("submit", async (e) => { e.preventDefault(); const f = e.target; $("#onberr").textContent = ""; $("#onbok").textContent = ""; try { const mods = [...f.querySelectorAll("input[name=m]:checked")].map((x) => x.value); const r = await api("POST", "/v1/admin/onboard", { id: f.elements.id.value, orgCode: f.elements.orgCode.value, name: f.elements.name.value, structure: "INDEPENDENT_ORGANIZATION", kiorly: f.elements.kiorly.value, modalities: mods }); $("#onbok").textContent = `${tr("onbDone")}: ${r.organizationId}`; } catch (err) { $("#onberr").textContent = errText(err); } });

  return { refresh: { overview: async () => { await Promise.all([overview(), commandCenter()]); }, reception: calendar, tech, rad, critical, billing: async () => { await Promise.all([billing(), intelligence()]); }, admin }, loadMe, can };
}
