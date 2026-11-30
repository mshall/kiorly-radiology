// Presentation only: every rule lives in the API. All server text is written with textContent only.
const T = {
  en: { title: "Kiorly Radiology", notDiag: "Preview image viewer: not for diagnostic use", signin: "Session", token: "Access token", save: "Use token", reception: "Reception", tech: "Technician", rad: "Radiologist", admin: "Configuration",
    newBooking: "New booking", create: "Create", claim: "Claim", worklist: "Worklist", refresh: "Refresh", content: "Report text", saveDraft: "Save draft", sign: "Sign (radiologists only)", release: "Release",
    config: "Configuration (versioned, audited)", reason: "Reason", apply: "Apply", marketplaceOn: "Marketplace listing on", result: "Last result", ready: "Ready", error: "Error" },
  ar: { title: "كيورلي للأشعة", notDiag: "عارض معاينة: غير مخصص للتشخيص", signin: "الجلسة", token: "رمز الدخول", save: "استخدم الرمز", reception: "الاستقبال", tech: "الفني", rad: "أخصائي الأشعة", admin: "الإعدادات",
    newBooking: "حجز جديد", create: "إنشاء", claim: "استلام إحالة", worklist: "قائمة العمل", refresh: "تحديث", content: "نص التقرير", saveDraft: "حفظ مسودة", sign: "توقيع (لأخصائيي الأشعة فقط)", release: "إصدار",
    config: "الإعدادات (بإصدارات ومراجعة)", reason: "السبب", apply: "تطبيق", marketplaceOn: "الظهور في السوق مفعّل", result: "آخر نتيجة", ready: "جاهز", error: "خطأ" },
};
let lang = "en", token = "";
try { token = sessionStorage.getItem("rm_token") ?? ""; } catch { /* storage may be blocked */ }
const $ = (s, r = document) => r.querySelector(s);
const out = $("#out");
const show = (v) => { out.textContent = typeof v === "string" ? v : JSON.stringify(v, null, 2); };

function applyLang() {
  document.documentElement.lang = lang; document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  for (const el of document.querySelectorAll("[data-i]")) { const t = T[lang][el.dataset.i]; if (t) el.textContent = t; }
  $("#lang").textContent = lang === "ar" ? "English" : "العربية";
}
async function api(method, path, body, headers = {}) {
  const res = await fetch(path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message ?? data.error ?? res.status), { data });
  return data;
}
const run = async (fn) => { try { show(await fn()); } catch (e) { show(`${T[lang].error}: ${e.data?.error ?? ""} ${e.message}`); } };
const iso = (v) => new Date(v).toISOString();

$("#lang").addEventListener("click", () => { lang = lang === "en" ? "ar" : "en"; applyLang(); });
$("#save").addEventListener("click", () => { token = $("#token").value.trim(); try { sessionStorage.setItem("rm_token", token); } catch {} $("#token").value = ""; $("#who").textContent = token ? T[lang].ready : ""; });
for (const tab of document.querySelectorAll("[data-tab]")) tab.addEventListener("click", () => {
  for (const t of document.querySelectorAll("[data-tab]")) { t.setAttribute("aria-selected", String(t === tab)); $("#" + t.dataset.tab).hidden = t !== tab; }
});
for (const b of document.querySelectorAll("[data-load]")) b.addEventListener("click", () => run(async () => {
  const rows = await api("GET", `/v1/worklists/${b.dataset.load}`); const ul = b.parentElement.querySelector(".list"); ul.replaceChildren();
  for (const r of rows) { const li = document.createElement("li"); li.textContent = Object.values(r).join(" · "); ul.append(li); }
  return rows;
}));
const forms = {
  booking: (f) => api("POST", "/v1/bookings", { serviceId: f.serviceId, patientKey: f.patientKey, equipmentId: f.equipmentId, start: iso(f.start), end: iso(f.end), ...(f.referralId ? { referralId: f.referralId } : {}) }, { "idempotency-key": crypto.randomUUID() }),
  claim: (f) => api("POST", "/v1/referrals/claim", { reference: f.reference, proof: f.proof }),
  draft: (f) => api("PUT", `/v1/reports/${encodeURIComponent(f.id)}/draft`, { content: { text: f.content }, aiAssisted: false }),
  config: (f) => api("PUT", `/v1/config/${encodeURIComponent(f.key)}`, { value: JSON.parse(f.value), reason: f.reason }),
  switch: (f) => api("PUT", `/v1/marketplace/${f.level}/${encodeURIComponent(f.id)}`, { enabled: f.enabled === "on", reason: f.reason }),
};
for (const form of document.querySelectorAll("form[data-act]")) form.addEventListener("submit", (e) => { e.preventDefault(); run(() => forms[form.dataset.act](Object.fromEntries(new FormData(form)))); });
for (const b of document.querySelectorAll("[data-act2]")) b.addEventListener("click", () => run(() => { const id = document.querySelector("#rad [name=id]").value; if (!id) throw new Error("Report ID"); return api("POST", `/v1/reports/${encodeURIComponent(id)}/${b.dataset.act2}`, {}); }));
applyLang(); if (token) $("#who").textContent = T[lang].ready;
