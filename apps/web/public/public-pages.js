// Public pages: report verification (code) and shared report (link). No sign-in, no storage, strict CSP. All text via textContent.
import { renderDocument } from "./sealed-view.js";
import { pageLanguage, extraCatalogue, dirOf } from "./locale.js";
const $ = (s) => document.querySelector(s);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
const LANG = await pageLanguage(); const AR = LANG === "ar";
const T_AR = { verifyTitle: "التحقق من تقرير أشعة", code: "رمز التحقق", check: "تحقق", valid: "تقرير صحيح وغير معدَّل.", superseded: "تقرير صحيح لكنه استُبدل بنسخة أحدث.", invalid: "لا يوجد تقرير بهذا الرمز.", centre: "المركز", signedAt: "تاريخ الختم", version: "النسخة", privacy: "لا يعرض هذا الفحص محتوى التقرير أو بيانات المريض.", wait: "جارٍ التحقق", sharedTitle: "تقرير أشعة مشارَك", print: "طباعة أو حفظ PDF", gone: "هذا الرابط غير صالح أو انتهت صلاحيته أو تم سحبه.", loading: "جارٍ التحميل" };
const T_EN = { verifyTitle: "Verify a radiology report", code: "Verification code", check: "Check", valid: "Valid report, unchanged.", superseded: "Valid report, but a newer version replaced it.", invalid: "No report matches this code.", centre: "Centre", signedAt: "Sealed on", version: "Version", privacy: "This check never shows report content or patient details.", wait: "Checking", sharedTitle: "Shared radiology report", print: "Print or save as PDF", gone: "This link is invalid, expired or withdrawn.", loading: "Loading" };
const T = LANG === "ar" ? T_AR : LANG === "en" ? T_EN : await extraCatalogue(LANG, "public-pages", T_EN);
document.documentElement.lang = LANG; document.documentElement.dir = dirOf(LANG);
for (const n of document.querySelectorAll("[data-t]")) n.textContent = T[n.dataset.t];
const post = async (path, body) => { const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) }; };
const form = $("#vform");
if (form) {
  const out = $("#vout"); const input = form.elements.code; const q = new URLSearchParams(location.search).get("code"); if (q) input.value = q;
  const run = async () => {
    out.replaceChildren(el("p", T.wait, "hint")); const r = await post("/v1/public/report-verify", { code: input.value });
    out.replaceChildren(); if (r.status === 429) { out.append(el("p", "429", "err")); return; }
    if (!r.data.valid) { out.append(el("p", T.invalid, "err")); return; }
    out.append(el("p", r.data.status === "CURRENT" ? T.valid : T.superseded, r.data.status === "CURRENT" ? "ok" : "err"));
    const dl = el("dl"); for (const [k, v] of [["centre", r.data.centre], ["signedAt", r.data.signedAt], ["version", String(r.data.versionNo)]]) dl.append(el("dt", T[k]), el("dd", v)); out.append(dl, el("p", T.privacy, "hint"));
  };
  form.addEventListener("submit", (e) => { e.preventDefault(); void run(); }); if (q) void run();
}
const box = $("#sbox");
if (box) {
  const token = location.hash.slice(1); history.replaceState(null, "", location.pathname); // keep the secret out of the address bar and history
  const show = async () => {
    box.replaceChildren(el("p", T.loading, "hint"));
    const r = await post("/v1/public/shares/open", { token });
    box.replaceChildren(); if (!r.ok) { box.append(el("p", T.gone, "err")); return; }
    box.append(renderDocument(r.data.document, el)); const b = el("button", T.print, "primary"); b.type = "button"; b.addEventListener("click", () => window.print()); box.append(b);
  };
  void show();
}
