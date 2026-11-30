// Presentation only: every rule lives in the API. All server text is written with textContent only.
const T = {
  en: { title: "Kiorly Radiology", notDiag: "Preview image viewer: not for diagnostic use", signin: "Session", token: "Access token", save: "Use token", reception: "Reception", tech: "Technician", rad: "Radiologist", admin: "Configuration",
    newBooking: "New booking", create: "Create", claim: "Claim", worklist: "Worklist", refresh: "Refresh", content: "Report text", saveDraft: "Save draft", sign: "Sign (radiologists only)", release: "Release",
    config: "Configuration (versioned, audited)", reason: "Reason", apply: "Apply", marketplaceOn: "Marketplace listing on", result: "Last result", ready: "Ready", error: "Error" },
  ar: { title: "كيورلي للأشعة", notDiag: "عارض معاينة: غير مخصص للتشخيص", signin: "الجلسة", token: "رمز الدخول", save: "استخدم الرمز", reception: "الاستقبال", tech: "الفني", rad: "أخصائي الأشعة", admin: "الإعدادات",
    newBooking: "حجز جديد", create: "إنشاء", claim: "استلام إحالة", worklist: "قائمة العمل", refresh: "تحديث", content: "نص التقرير", saveDraft: "حفظ مسودة", sign: "توقيع (لأخصائيي الأشعة فقط)", release: "إصدار",
    config: "الإعدادات (بإصدارات ومراجعة)", reason: "السبب", apply: "تطبيق", marketplaceOn: "الظهور في السوق مفعّل", result: "آخر نتيجة", ready: "جاهز", error: "خطأ" },
};
Object.assign(T.en, {
  patients: "Patients", ptTitle: "Find or register a patient", ptHint: "Look up first: a shared phone number alone is not the same person. Nothing is merged or linked automatically.",
  ptName: "Full name", ptDob: "Date of birth", ptSex: "Sex", ptSexNone: "Not stated", ptF: "Female", ptM: "Male", ptPhone: "Phone", ptNid: "National ID",
  ptLookup: "Look up", ptRegister: "Register new patient", ptMatches: "Possible existing patients", ptNone: "No existing patient matches.", ptUse: "Use this patient",
  ptNeed: "Name, date of birth and phone are needed to register.", ptRegistered: "Patient registered", ptFilled: "Details filled from the passport. Review them, then register.",
  ppTitle: "Kiorex Passport", ppHint: "Ask the patient to show their Kiorex Passport code. The patient approves on their own phone; you only receive what they allow.",
  ppToken: "Code text", ppRead: "Read code", ppCamera: "Scan with camera", ppWaiting: "Waiting for the patient to approve on their phone...", ppGranted: "Shared by the patient", ppNotGranted: "Not shared",
  ppLink: "Link this patient", ppFill: "Fill the form from the passport", ppLinked: "Linked to this Kiorex patient", ppLinkedDone: "Patient linked", ppNever: "Matching never links or merges by itself: you choose.",
  ppDENIED: "The patient declined.", ppEXPIRED: "The request expired.", ppREVOKED: "The patient withdrew the share.", ppALREADY_DELIVERED: "These details were already delivered. Scan a new code.",
  ppDependant: "Dependant", ppGuardian: "Phone belongs to the patient's guardian.", ppAgree: "agree", ppDisagree: "differ",
  f_name: "Name", f_dob: "Date of birth", f_sex: "Sex", f_phone: "Phone", f_nationalIdLast4: "National ID (last 4)",
  o_VERIFIED_EXISTING: "Same person", o_POSSIBLE_MATCH: "Possible match", o_CONFLICT: "Conflicting details", o_NO_MATCH: "No match", o_INSUFFICIENT_INFO: "Not enough details",
  a_nationalId: "National ID", a_mobile: "Phone", a_name: "Name", a_dob: "Date of birth", a_sex: "Sex",
  e_PASSPORT_TOKEN_INVALID: "This is not a valid Kiorex Passport code.", e_PASSPORT_TOKEN_EXPIRED: "This code has expired. Ask the patient to show a new one.", e_PASSPORT_TOKEN_REPLAYED: "This code was already used. Ask the patient to show a new one.",
  e_PASSPORT_TOKEN_REVOKED: "The patient cancelled this code. Ask for a new one.", e_PASSPORT_WRONG_SCOPE: "This code was made for a different provider.", e_PASSPORT_WRONG_PURPOSE: "This code was made for a different purpose.",
  e_PASSPORT_GRANT_REQUIRED: "The patient has not shared their identity with this centre yet.", e_PASSPORT_SUBJECT_UNAVAILABLE: "The person behind this code is no longer available.", e_PASSPORT_APPROVAL_NOT_FOUND: "This approval request was not found.",
  e_PASSPORT_DISABLED: "The Kiorex Passport is switched off. Register the patient manually.", e_PASSPORT_NOT_AVAILABLE: "The Kiorex Passport is not available right now. Register the patient manually.", e_PASSPORT_RATE_LIMITED: "Too many scans. Wait a minute and try again.",
  e_PASSPORT_UNREACHABLE: "Kiorex could not be reached. Register the patient manually or try again.", e_PASSPORT_NOT_CONNECTED: "This centre is not connected to Kiorex yet.", e_PASSPORT_REFUSED: "Kiorex refused this request.",
  e_PASSPORT_REF_ALREADY_LINKED: "This Kiorex patient is already linked to a patient here. Open that record.", e_PATIENT_LINKED_TO_OTHER_PASSPORT: "This patient is already linked to a different Kiorex patient.",
  e_PATIENT_ALREADY_EXISTS: "A matching patient is already registered. Link that patient instead.", e_DUPLICATE_SUSPECTED: "A patient with the same date of birth and phone exists. Check the list above.",
  e_NATIONAL_ID_INVALID: "This is not a valid Egyptian National ID.", e_FORBIDDEN: "You do not have permission for this.", e_UNAUTHENTICATED: "Enter a valid access token first.", e_DOB_INVALID: "Enter a valid date of birth.",
});
Object.assign(T.ar, {
  patients: "المرضى", ptTitle: "البحث عن مريض أو تسجيله", ptHint: "ابحث أولًا: الهاتف المشترك وحده لا يعني نفس الشخص. لا يتم أي دمج أو ربط تلقائيًا.",
  ptName: "الاسم الكامل", ptDob: "تاريخ الميلاد", ptSex: "النوع", ptSexNone: "غير محدد", ptF: "أنثى", ptM: "ذكر", ptPhone: "الهاتف", ptNid: "الرقم القومي",
  ptLookup: "بحث", ptRegister: "تسجيل مريض جديد", ptMatches: "مرضى محتملون موجودون", ptNone: "لا يوجد مريض مطابق.", ptUse: "استخدم هذا المريض",
  ptNeed: "الاسم وتاريخ الميلاد والهاتف مطلوبة للتسجيل.", ptRegistered: "تم تسجيل المريض", ptFilled: "تمت تعبئة البيانات من الجواز. راجعها ثم سجّل.",
  ppTitle: "جواز كيوريكس", ppHint: "اطلب من المريض إظهار رمز جواز كيوريكس. يوافق المريض من هاتفه ولا تصلك إلا البيانات التي يسمح بها.",
  ppToken: "نص الرمز", ppRead: "قراءة الرمز", ppCamera: "مسح بالكاميرا", ppWaiting: "في انتظار موافقة المريض على هاتفه...", ppGranted: "ما شاركه المريض", ppNotGranted: "غير مشارَك",
  ppLink: "ربط هذا المريض", ppFill: "تعبئة النموذج من الجواز", ppLinked: "مرتبط بهذا المريض في كيوريكس", ppLinkedDone: "تم ربط المريض", ppNever: "المطابقة لا تربط ولا تدمج تلقائيًا: القرار لك.",
  ppDENIED: "رفض المريض.", ppEXPIRED: "انتهت صلاحية الطلب.", ppREVOKED: "سحب المريض المشاركة.", ppALREADY_DELIVERED: "تم تسليم هذه البيانات من قبل. امسح رمزًا جديدًا.",
  ppDependant: "تابع", ppGuardian: "الهاتف يخص ولي أمر المريض.", ppAgree: "متطابق", ppDisagree: "مختلف",
  f_name: "الاسم", f_dob: "تاريخ الميلاد", f_sex: "النوع", f_phone: "الهاتف", f_nationalIdLast4: "الرقم القومي (آخر 4)",
  o_VERIFIED_EXISTING: "نفس الشخص", o_POSSIBLE_MATCH: "تطابق محتمل", o_CONFLICT: "بيانات متعارضة", o_NO_MATCH: "لا تطابق", o_INSUFFICIENT_INFO: "بيانات غير كافية",
  a_nationalId: "الرقم القومي", a_mobile: "الهاتف", a_name: "الاسم", a_dob: "تاريخ الميلاد", a_sex: "النوع",
  e_PASSPORT_TOKEN_INVALID: "هذا الرمز ليس رمز جواز كيوريكس صالحًا.", e_PASSPORT_TOKEN_EXPIRED: "انتهت صلاحية هذا الرمز. اطلب من المريض إظهار رمز جديد.", e_PASSPORT_TOKEN_REPLAYED: "تم استخدام هذا الرمز من قبل. اطلب من المريض إظهار رمز جديد.",
  e_PASSPORT_TOKEN_REVOKED: "ألغى المريض هذا الرمز. اطلب رمزًا جديدًا.", e_PASSPORT_WRONG_SCOPE: "هذا الرمز مخصص لجهة أخرى.", e_PASSPORT_WRONG_PURPOSE: "هذا الرمز مخصص لغرض آخر.",
  e_PASSPORT_GRANT_REQUIRED: "لم يشارك المريض هويته مع هذا المركز بعد.", e_PASSPORT_SUBJECT_UNAVAILABLE: "الشخص المرتبط بهذا الرمز لم يعد متاحًا.", e_PASSPORT_APPROVAL_NOT_FOUND: "لم يتم العثور على طلب الموافقة.",
  e_PASSPORT_DISABLED: "جواز كيوريكس متوقف حاليًا. سجّل المريض يدويًا.", e_PASSPORT_NOT_AVAILABLE: "جواز كيوريكس غير متاح الآن. سجّل المريض يدويًا.", e_PASSPORT_RATE_LIMITED: "محاولات مسح كثيرة. انتظر دقيقة ثم حاول مجددًا.",
  e_PASSPORT_UNREACHABLE: "تعذّر الاتصال بكيوريكس. سجّل المريض يدويًا أو حاول مجددًا.", e_PASSPORT_NOT_CONNECTED: "هذا المركز غير متصل بكيوريكس بعد.", e_PASSPORT_REFUSED: "رفضت كيوريكس هذا الطلب.",
  e_PASSPORT_REF_ALREADY_LINKED: "هذا المريض مرتبط بالفعل بمريض هنا. افتح ذلك السجل.", e_PATIENT_LINKED_TO_OTHER_PASSPORT: "هذا المريض مرتبط بالفعل بمريض آخر في كيوريكس.",
  e_PATIENT_ALREADY_EXISTS: "يوجد مريض مطابق مسجل بالفعل. اربط ذلك المريض بدلًا من إنشاء سجل جديد.", e_DUPLICATE_SUSPECTED: "يوجد مريض بنفس تاريخ الميلاد والهاتف. راجع القائمة أعلاه.",
  e_NATIONAL_ID_INVALID: "الرقم القومي غير صالح.", e_FORBIDDEN: "ليس لديك صلاحية لهذا الإجراء.", e_UNAUTHENTICATED: "أدخل رمز دخول صالحًا أولًا.", e_DOB_INVALID: "أدخل تاريخ ميلاد صحيحًا.",
});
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

// ---- Patients: look up, register, Kiorex Passport scan (the API decides everything; this only presents it) ----
const tr = (k) => T[lang][k] ?? k;
const errText = (e) => T[lang]["e_" + (e.data?.error ?? "")] ?? `${T[lang].error}: ${e.data?.error ?? e.message}`;
const ptForm = $("#ptform"), ppForm = $("#ppform"), ptStatus = $("#ptstatus"), ppStatus = $("#ppstatus"), ppResult = $("#ppresult"), ptMatches = $("#ptmatches");
let passportRef = null, pollTimer = null;
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v !== undefined && v !== null));
const ptValues = () => clean(Object.fromEntries(new FormData(ptForm)));
function candidateRow(c, actionKey, onAction, linked) {
  const li = el("li", undefined, "cand");
  li.append(el("span", c.masked?.name ?? "-"), el("span", `${c.patientKey.slice(0, 11)} ${c.masked?.nationalId ?? ""}`, "mono"));
  li.append(el("span", tr("o_" + c.outcome), c.outcome === "VERIFIED_EXISTING" ? "tag ok" : "tag warn"));
  for (const r of c.reasons.filter((x) => x.result === "agree" || x.result === "disagree")) {
    const t = el("span", `${tr("a_" + r.attribute)} ${r.result === "agree" ? "✓" : "✗"}`, "tag");
    t.append(el("span", ` ${r.result === "agree" ? tr("ppAgree") : tr("ppDisagree")}`, "sr"));
    li.append(t);
  }
  if (linked) li.append(el("span", tr("ppLinked"), "tag ok"));
  else { const b = el("button", tr(actionKey), "go"); b.type = "button"; b.addEventListener("click", () => onAction(c)); li.append(b); }
  return li;
}
const showMatches = (ul, cands, actionKey, onAction, linkedKey) => { ul.replaceChildren(); if (!cands.length) ul.append(el("li", tr("ptNone"))); for (const c of cands.slice(0, 5)) ul.append(candidateRow(c, actionKey, onAction, linkedKey === c.patientKey)); };
const usePatient = (c) => { document.querySelector("#reception [name=patientKey]").value = c.patientKey; document.querySelector("[data-tab=reception]").click(); };

ptForm.addEventListener("submit", async (e) => {
  e.preventDefault(); ptStatus.textContent = "";
  const v = ptValues(); const body = clean({ name: v.fullName, dob: v.dob, sex: v.sex, phone: v.phone, nationalId: v.nationalId });
  try { const r = await api("POST", "/v1/patients/identity/match", body); showMatches(ptMatches, r.candidates, "ptUse", usePatient); } catch (err) { ptStatus.textContent = errText(err); }
});
$("#ptregister").addEventListener("click", async () => {
  const v = ptValues(); ptStatus.textContent = "";
  if (!v.fullName || !v.dob || !v.phone) { ptStatus.textContent = tr("ptNeed"); return; }
  const draft = clean({ fullName: v.fullName, dob: v.dob, phone: v.phone, sex: v.sex, nationalId: v.nationalId });
  try {
    const r = passportRef ? await api("POST", "/v1/patients/identity/passport/confirm", { action: "CREATE", kiorexPatientRef: passportRef, draft }) : await api("POST", "/v1/patients", draft);
    passportRef = null; ptStatus.textContent = `${tr("ptRegistered")}: ${r.patientKey}`; show(r);
  } catch (err) { ptStatus.textContent = errText(err); }
});

function renderPassport(g) {
  ppResult.replaceChildren();
  const fieldsP = el("p"); fieldsP.append(el("strong", `${tr("ppGranted")}: `));
  for (const f of g.grantedFields) fieldsP.append(el("span", tr("f_" + f), "tag ok"), document.createTextNode(" "));
  if (g.notGrantedFields.length) { fieldsP.append(el("strong", ` ${tr("ppNotGranted")}: `)); for (const f of g.notGrantedFields) fieldsP.append(el("span", tr("f_" + f), "tag"), document.createTextNode(" ")); }
  ppResult.append(fieldsP);
  if (g.subjectKind === "DEPENDANT") ppResult.append(el("p", `${tr("ppDependant")}${g.contactIsGuardian ? ": " + tr("ppGuardian") : ""}`, "hint"));
  ppResult.append(el("h3", tr("ptMatches")));
  const ul = el("ul", undefined, "list");
  showMatches(ul, g.match.candidates, "ppLink", async (c) => {
    try { await api("POST", "/v1/patients/identity/passport/confirm", { action: "LINK", kiorexPatientRef: g.kiorexPatientRef, patientKey: c.patientKey }); ppStatus.textContent = tr("ppLinkedDone"); } catch (err) { ppStatus.textContent = errText(err); }
  }, g.linkedPatientKey);
  ppResult.append(ul);
  if (g.draft && !g.linkedPatientKey) {
    const b = el("button", tr("ppFill")); b.type = "button";
    b.addEventListener("click", () => { for (const [k, v] of [["fullName", g.draft.fullName], ["dob", g.draft.dob], ["phone", g.draft.phone], ["sex", g.draft.sex]]) if (v) ptForm.elements[k].value = v; passportRef = g.kiorexPatientRef; ptStatus.textContent = tr("ptFilled"); ptForm.elements.fullName.focus(); });
    ppResult.append(b);
  }
  ppResult.append(el("p", tr("ppNever"), "hint"));
}
function handlePassport(r) {
  clearTimeout(pollTimer);
  if (r.status === "PENDING_PATIENT_APPROVAL") {
    ppStatus.textContent = tr("ppWaiting");
    pollTimer = setTimeout(() => api("GET", `/v1/patients/identity/passport/approvals/${encodeURIComponent(r.approvalId)}`).then(handlePassport).catch((e) => { ppStatus.textContent = errText(e); }), Math.min(10, Math.max(2, Number(r.pollAfterSeconds) || 3)) * 1000);
  } else if (r.status === "GRANTED") { ppStatus.textContent = ""; renderPassport(r); }
  else ppStatus.textContent = tr("pp" + r.status);
}
const isToken = (t) => /^kxhp1\.[A-Za-z0-9_.-]{5,4000}$/.test(t);
async function startScan(raw) {
  const t = raw.trim(); ppResult.replaceChildren();
  if (!isToken(t)) { ppStatus.textContent = tr("e_PASSPORT_TOKEN_INVALID"); return; }
  ppForm.elements.token.value = ""; ppStatus.textContent = tr("ppWaiting");
  try { handlePassport(await api("POST", "/v1/patients/identity/passport/redeem", { token: t })); } catch (e) { ppStatus.textContent = errText(e); }
}
ppForm.addEventListener("submit", (e) => { e.preventDefault(); void startScan(ppForm.elements.token.value); });
if ("BarcodeDetector" in window) {
  const camBtn = $("#ppcamera"), video = $("#ppvideo"); camBtn.hidden = false; let stream = null;
  const stop = () => { stream?.getTracks().forEach((x) => x.stop()); stream = null; video.hidden = true; };
  camBtn.addEventListener("click", async () => {
    if (stream) return stop();
    try {
      const det = new window.BarcodeDetector({ formats: ["qr_code"] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }); video.srcObject = stream; video.hidden = false; await video.play();
      while (stream) { const found = await det.detect(video).catch(() => []); const hit = found.map((f) => f.rawValue).find(isToken); if (hit) { stop(); void startScan(hit); return; } await new Promise((r) => setTimeout(r, 300)); }
    } catch { stop(); }
  });
}
applyLang(); if (token) $("#who").textContent = T[lang].ready;
