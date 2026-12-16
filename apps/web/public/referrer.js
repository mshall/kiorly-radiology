// S21 referrer page. Public: a referrer link (#o=<org>&l=<link>&s=<secret>, kept out of the address bar) shows one referral; signing in with Kiorly Passport
// binds the account so later visits list every referral the patient agreed to share. The session token lives in sessionStorage only. textContent only.
import { renderDocument } from "./sealed-view.js";
import { pageLanguage, extraCatalogue, dirOf } from "./locale.js";
const $ = (s) => document.querySelector(s);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
const LANG = await pageLanguage(); const AR = LANG === "ar";
const T_AR = { title: "إحالاتك", intro: "تابع المرضى الذين أحلتهم: الحجز والفحص والتقرير بعد اعتماده. تظهر هنا فقط الإحالات التي وافق المريض على مشاركتها.", signin: "تسجيل الدخول عبر Kiorly Passport", signout: "تسجيل الخروج", loading: "جارٍ التحميل", gone: "هذا الرابط غير صالح أو انتهت صلاحيته أو تم سحبه.", none: "لا توجد إحالات مشاركة حاليًا.", keep: "سجّل الدخول للاحتفاظ بالوصول إلى إحالاتك.", failed: "تعذّر تسجيل الدخول.", open: "عرض التقرير", RECEIVED: "مستلمة", ACCEPTED: "مقبولة", SCHEDULED: "محجوزة", SEEN: "تم الفحص", RESULT_RELEASED: "التقرير متاح", CLOSED: "مغلقة", CANCELLED: "ملغاة", DECLINED: "مرفوضة" };
const T_EN = { title: "Your referrals", intro: "Follow the patients you referred: booked, seen, and the report once it is released. Only referrals the patient agreed to share appear here.", signin: "Sign in with Kiorly Passport", signout: "Sign out", loading: "Loading", gone: "This link is invalid, expired or withdrawn.", none: "No shared referrals at the moment.", keep: "Sign in to keep access to your referrals.", failed: "Sign-in did not complete.", open: "Open report", RECEIVED: "Received", ACCEPTED: "Accepted", SCHEDULED: "Booked", SEEN: "Seen", RESULT_RELEASED: "Report available", CLOSED: "Closed", CANCELLED: "Cancelled", DECLINED: "Declined" };
const T = LANG === "ar" ? T_AR : LANG === "en" ? T_EN : await extraCatalogue(LANG, "referrer", T_EN);
document.documentElement.lang = LANG; document.documentElement.dir = dirOf(LANG);
for (const n of document.querySelectorAll("[data-t]")) n.textContent = T[n.dataset.t];
const KEY = "kiorly_referrer";
const get = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || "{}"); } catch { return {}; } };
const set = (v) => { try { sessionStorage.setItem(KEY, JSON.stringify(v)); } catch { /* storage blocked: the page still shows the link */ } };
const api = async (method, path, body, token) => { const r = await fetch(path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) }; };
const status = (t, cls = "hint") => $("#rstatus").replaceChildren(el("p", t, cls));
const date = (v) => (v ? String(v).slice(0, 10) : "");

function card(r, openReport) {
  const c = el("div", undefined, "item"); c.append(el("strong", `${T[r.state] ?? r.state}`), el("span", ` · ${date(r.receivedAt)}${r.scheduledFor ? ` · ${date(r.scheduledFor)}` : ""}`, "hint"));
  for (const x of r.results ?? []) { const b = el("button", `${T.open}: ${x.title}`, "ghost"); b.type = "button"; b.addEventListener("click", () => openReport(x.resultRef)); c.append(b); }
  return c;
}
async function showDoc(res) { const box = $("#rdoc"); box.replaceChildren(); if (res.ok) box.append(renderDocument(res.data.document, el)); else box.append(el("p", T.gone, "err")); }

async function signedIn(s) {
  $("#rsignin").hidden = true; $("#rsignout").hidden = false; status(T.loading);
  const r = await api("GET", "/v1/referrer/referrals", undefined, s.token);
  if (!r.ok) { set({}); status(T.gone, "err"); $("#rsignin").hidden = false; $("#rsignout").hidden = true; return; }
  status(r.data.referrals.length ? "" : T.none);
  $("#rlist").replaceChildren(...r.data.referrals.map((x) => card(x, (rid) => api("GET", `/v1/referrer/referrals/${encodeURIComponent(x.referralId)}/reports/${encodeURIComponent(rid)}`, undefined, s.token).then(showDoc))));
}
async function start() {
  const st = get();
  // 1. coming back from Passport: claim with the saved link, or sign in to the saved centre
  const pp = window.kiorlyPassport?.pending();
  if (pp) {
    if (pp.error) { status(T.failed, "err"); } else {
      const r = st.link ? await api("POST", "/v1/public/referrer/claim", { orgId: st.link.o, linkId: st.link.l, secret: st.link.s, ...pp.exchange }) : await api("POST", "/v1/public/referrer/signin", { orgId: st.orgId, ...pp.exchange });
      if (r.ok) { set({ orgId: st.link?.o ?? st.orgId, session: r.data }); return signedIn(r.data); }
      status(T.failed, "err");
    }
  }
  // 2. a link in the fragment: keep it out of the address bar, show that one referral, offer to sign in
  const h = new URLSearchParams(location.hash.slice(1)); if (h.get("o") && h.get("l") && h.get("s")) { set({ ...st, link: { o: h.get("o"), l: h.get("l"), s: h.get("s") }, orgId: h.get("o") }); history.replaceState(null, "", location.pathname); }
  const cur = get();
  if (cur.session?.token) return signedIn(cur.session);
  if (cur.link) {
    status(T.loading); const r = await api("POST", "/v1/public/referrer", { orgId: cur.link.o, linkId: cur.link.l, secret: cur.link.s });
    if (!r.ok) { status(T.gone, "err"); return; }
    status(T.keep); $("#rlist").replaceChildren(card(r.data, (rid) => api("POST", "/v1/public/referrer", { orgId: cur.link.o, linkId: cur.link.l, secret: cur.link.s, reportId: rid }).then(showDoc)));
  } else if (!cur.orgId) { status(T.gone, "err"); return; }
  const cfg = await api("GET", "/v1/public/referrer/config"); if (cfg.ok && cfg.data.passport?.enabled) $("#rsignin").hidden = false;
  $("#rsignin").addEventListener("click", async () => { $("#rsignin").disabled = true; try { await window.kiorlyPassport.start(cfg.data.passport, { lang: AR ? "ar" : "en" }); } catch { $("#rsignin").disabled = false; status(T.failed, "err"); } });
}
$("#rsignout").addEventListener("click", () => { set({}); location.reload(); });
void start();
