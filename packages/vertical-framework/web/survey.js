/**
 * KVF shared post-visit survey page (S08). Public, no sign-in. The signed link token sits in the URL fragment (#v1...), so it never reaches a server log or a
 * Referer. Shows the practice and the questions only; answers go to POST /survey/v1/<token>. Arabic by default with right-to-left layout; English on request.
 */
const API = "/survey/v1/";
const T = {
  ar: { title: "استبيان الزيارة", loading: "جارٍ التحميل…", invalid: "رابط الاستبيان غير صالح.", expired: "انتهت صلاحية رابط الاستبيان.", done: "سبق أن أرسلت رأيك في هذه الزيارة. شكرًا لك.", send: "إرسال", sending: "جارٍ الإرسال…", thanks: "شكرًا لك! تم استلام رأيك.", fail: "تعذّر الإرسال. حاول مرة أخرى.", required: "هذا السؤال مطلوب.", yes: "نعم", no: "لا", npsLow: "غير محتمل إطلاقًا", npsHigh: "محتمل جدًا", optional: "(اختياري)", lang: "English" },
  en: { title: "Visit survey", loading: "Loading…", invalid: "This survey link is not valid.", expired: "This survey link has expired.", done: "You have already answered for this visit. Thank you.", send: "Send", sending: "Sending…", thanks: "Thank you! Your answers were received.", fail: "Sending failed. Please try again.", required: "This question needs an answer.", yes: "Yes", no: "No", npsLow: "Not at all likely", npsHigh: "Extremely likely", optional: "(optional)", lang: "العربية" },
};
let lang = (() => { try { return localStorage.getItem("kiorly_lang") === "en" ? "en" : "ar"; } catch { return "ar"; } })();
const token = location.hash.slice(1);
let data = null; let sent = false;
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (v === null || v === undefined || v === false) continue; if (k === "onclick") e.addEventListener("click", v); else e.setAttribute(k, v === true ? "" : String(v)); } e.append(...kids.filter((x) => x !== null && x !== undefined)); return e; };
const call = (method, body) => fetch(`${API}${encodeURIComponent(token)}`, { method, headers: body ? { "content-type": "application/json" } : {}, ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

function radios(q, name, options, t) {
  const legendId = `lg-${q.id}`;
  const fs = el("fieldset", { class: "stack", "aria-describedby": `er-${q.id}` }, el("legend", { id: legendId }, q.label[lang], q.required ? null : ` ${t.optional}`));
  const row = el("div", { class: "chips", role: "presentation" });
  for (const [value, label] of options) { const id = `${name}-${value}`; row.append(el("label", { class: "chip", for: id }, el("input", { type: "radio", id, name, value: String(value), required: !!q.required }), ` ${label}`)); }
  fs.append(row); return fs;
}
function render() {
  const t = T[lang]; document.documentElement.lang = lang; document.documentElement.dir = lang === "ar" ? "rtl" : "ltr"; document.title = t.title; $("#sv-h").textContent = t.title;
  $("#sv-lang").textContent = t.lang; $("#sv-lang").setAttribute("lang", lang === "ar" ? "en" : "ar");
  const form = $("#sv-form"); form.replaceChildren(); form.hidden = true;
  if (!data) return;
  $("#sv-practice").textContent = lang === "ar" && data.practice.nameAr ? data.practice.nameAr : data.practice.name;
  if (sent) { $("#sv-status").textContent = t.thanks; return; }
  if (data.answered) { $("#sv-status").textContent = t.done; return; }
  $("#sv-status").textContent = "";
  for (const q of data.questions) {
    let field;
    if (q.kind === "NPS") { field = radios(q, `q-${q.id}`, Array.from({ length: 11 }, (_, i) => [i, new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en-GB").format(i)]), t); field.append(el("p", { class: "hint" }, `0 = ${t.npsLow} · 10 = ${t.npsHigh}`)); }
    else if (q.kind === "RATING_5") field = radios(q, `q-${q.id}`, [1, 2, 3, 4, 5].map((i) => [i, new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en-GB").format(i)]), t);
    else if (q.kind === "YES_NO") field = radios(q, `q-${q.id}`, [["true", t.yes], ["false", t.no]], t);
    else { const id = `q-${q.id}`; field = el("div", { class: "stack" }, el("label", { for: id }, q.label[lang], q.required ? null : ` ${t.optional}`), el("textarea", { id, name: id, maxlength: "2000", rows: "4", ...(q.required ? { "aria-required": "true" } : {}), "aria-describedby": `er-${q.id}` })); }
    field.append(el("p", { class: "err", id: `er-${q.id}`, "aria-live": "polite" }));
    form.append(field);
  }
  form.append(el("button", { class: "btn block", type: "submit" }, t.send)); form.hidden = false;
}
async function submit(ev) {
  ev.preventDefault(); const t = T[lang]; const answers = {}; let firstBad = null;
  for (const q of data.questions) {
    const er = $(`#er-${q.id}`); er.textContent = "";
    let v;
    if (q.kind === "TEXT") { const x = $(`#q-${q.id}`).value.trim(); if (x) v = x; }
    else { const c = document.querySelector(`input[name="q-${q.id}"]:checked`); if (c) v = q.kind === "YES_NO" ? c.value === "true" : Number(c.value); }
    if (v === undefined) { if (q.required) { er.textContent = t.required; firstBad ??= q; } continue; }
    answers[q.id] = v;
  }
  if (firstBad) { (document.querySelector(`input[name="q-${firstBad.id}"]`) ?? $(`#q-${firstBad.id}`))?.focus(); return; }
  const btn = $("#sv-form button[type=submit]"); btn.disabled = true; $("#sv-status").textContent = t.sending;
  const r = await call("POST", { answers });
  if (r.status === 201) { sent = true; render(); $("#sv-h").focus?.(); return; }
  if (r.status === 409) { data.answered = true; render(); return; }
  $("#sv-status").textContent = t.fail; btn.disabled = false;
}
async function load() {
  const t = T[lang];
  if (!/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) { $("#sv-status").textContent = t.invalid; return; }
  const r = await call("GET");
  if (r.status !== 200) { $("#sv-status").textContent = r.status === 410 ? t.expired : t.invalid; return; }
  data = r.body; render();
}
const lb = el("button", { class: "btn ghost sm", type: "button", id: "sv-lang", onclick: () => { lang = lang === "ar" ? "en" : "ar"; try { localStorage.setItem("kiorly_lang", lang); } catch { /* storage blocked */ } render(); if (!data) load(); } }, T[lang].lang);
document.querySelector(".login-card").append(lb);
$("#sv-form").addEventListener("submit", submit);
render(); load();
