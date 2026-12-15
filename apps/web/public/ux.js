// Shared interaction pieces for the Radiology workspaces (UX audit, 3 Dec 2026). Presentation only; strict CSP (no inline script or style, textContent only).
//  - confirmAction: an accessible confirmation dialog for destructive or irreversible actions, with an optional required reason (replaces window.prompt)
//  - emptyState: guidance instead of a blank panel, with an optional next step
//  - tabs: roving focus, arrow keys, Home and End, deep links (#tab) and the browser's back button

export const STRINGS = {
  en: {
    signOut: "Sign out", saveSettings: "Save", keepIt: "Keep it", confirmTitle: "Are you sure?", reasonRequired: "Reason (required)", reasonShort: "Give a reason of at least 3 characters.",
    cfCancelBooking: "Cancel this booking?", cfCancelBookingBody: "The slot is freed and the patient is no longer expected. This cannot be undone; a new booking is needed to bring them back.",
    cfNoShow: "Mark as no-show?", cfNoShowBody: "The booking closes as a no-show and counts in the no-show rate.",
    cfSign: "Sign this report?", cfSignBody: "Signing seals this version under your name. After signing, changes need an addendum or an amendment.",
    cfRelease: "Release this report?", cfReleaseBody: "The patient (and the referrer, when linked) can read it from now on. A released report can only be corrected by an addendum or an amendment.",
    cfVoid: "Void this charge?", cfVoidBody: "The charge is cancelled and recorded with your reason. It cannot be invoiced afterwards.",
    cfRevoke: "Withdraw this link?", cfRevokeBody: "Anyone holding the link loses access at once.",
    cfDeactivate: "Deactivate this template?", cfDeactivateBody: "Radiologists can no longer choose it. Reports already written are not changed.",
    cfRepeat: "Repeat this examination?", cfRepeatBody: "A new acquisition is requested; the incomplete one stays on record.",
    cfQcFail: "Fail quality control?", cfQcFailBody: "The images are rejected and the examination needs to be repeated.",
    cfDisablePacs: "Disable the archive connection?", cfDisablePacsBody: "Images are no longer fetched or attached until it is enabled again.",
    cfDisconnectDrive: "Disconnect Google Drive?", cfDisconnectDriveBody: "Access is revoked and queued exports are cancelled. Files already in Drive stay there.",
    emptyBookings: "No bookings on this day.", emptyBookingsHint: "Choose another day, or create a booking for a patient.",
    emptyTech: "Nothing is waiting for the technician.", emptyTechHint: "Examinations appear here when a patient is checked in.",
    emptyRad: "No reports are waiting for you.", emptyRadHint: "Examinations appear here once their images pass quality control.",
    emptyCritical: "No critical results.", emptyCriticalHint: "When a radiologist raises one, it stays here until someone acknowledges it.",
    emptyBilling: "No charges yet.", emptyBillingHint: "A charge is created when a booking is paid or an examination is completed.",
    emptyTemplates: "No templates yet.", emptyTemplatesHint: "Create the first one below; radiologists can then start from it.",
    emptyOverview: "Nothing needs attention.",
    uploadImages: "Upload images", uploadImagesHint: "DICOM, PDF, JPEG or PNG, up to 512 MB.", findInArchive: "Find study in the archive", retryTransfer: "Retry transfer",
    studyCheckAgain: "Check the archive again", studyReview: "Review the held study", studySetAside: "Set aside", studySetAsideBody: "The study is kept in the archive and in the audit trail, and is never attached to this examination.", studyPatientMismatch: "Different patient in the archive", studyPatientOk: "Patient matches", studySetAsideDone: "Set aside earlier", studyImages: "images", studyUnmatched: "Studies without an order", studyUnmatchedHint: "Images in the archive today whose accession number is not an examination here. Correct the accession at the machine or in the archive, then use Find study.", studyUnmatchedNone: "No unmatched studies for today.", studyUnmatchedUnsupported: "This list needs an archive connection that belongs to your centre only.", studyNoAccession: "No accession number",
    studyHoldNote: "The images do not match this patient or accession. Check them with the archive before linking.", uploading: "Uploading…", uploaded: "Uploaded",
    licTitle: "Facility licences", licHint: "Recorded as your centre holds them. Kiorly marketplace shows them when it reviews your listing; Kiorly does not verify them with the regulator.",
    licNo: "Facility licence number", licUntil: "Facility licence valid until", radNo: "Radiation licence number", radUntil: "Radiation licence valid until", licSave: "Save licences",
    licExpired: "Expired", licExpiring: "Expires within 60 days", licMissing: "Not recorded", noBranches: "No branches yet.",
    showLog: "Technical log", loading: "Loading…", stepDraft: "Draft", stepSigned: "Signed", stepReleased: "Released", reportProgress: "Report progress",
    openCritical: "Open critical results", booked: "Booked",
    kpTitle: "Online payment (Kiorly Pay)", kpHint: "The patient pays on the link; the booking is marked paid only when the payment is confirmed by the gateway.", kpDeposit: "Deposit link", kpFull: "Full payment link", kpLink: "Payment link",
    kpRefund: "Refund", kpNone: "No online payment yet.", cfKpRefund: "Refund this online payment?", cfKpRefundBody: "The refund goes back to the patient's payment method through Kiorly Pay. The booking shows it once the gateway confirms it.",
    kps_REQUIRES_METHOD: "Waiting for the patient", kps_REQUIRES_ACTION: "Waiting for the patient", kps_PROCESSING: "Processing", kps_AUTHORIZED: "Authorised", kps_SUCCEEDED: "Paid", kps_PARTIALLY_REFUNDED: "Partly refunded", kps_REFUNDED: "Refunded", kps_CANCELED: "Cancelled", kps_FAILED: "Failed", kps_UNKNOWN: "Being checked",
    kp_DEPOSIT: "Deposit", kp_FULL: "Full payment", kpRefundAsked: "Refund requested",
  },
  ar: {
    signOut: "تسجيل الخروج", saveSettings: "حفظ", keepIt: "تراجع", confirmTitle: "هل أنت متأكد؟", reasonRequired: "السبب (مطلوب)", reasonShort: "اكتب سببًا من 3 أحرف على الأقل.",
    cfCancelBooking: "إلغاء هذا الحجز؟", cfCancelBookingBody: "يُحرَّر الموعد ولا يُنتظر المريض بعد الآن. لا يمكن التراجع؛ يلزم حجز جديد لإعادته.",
    cfNoShow: "تسجيل عدم الحضور؟", cfNoShowBody: "يُغلق الحجز كعدم حضور ويُحتسب في نسبة عدم الحضور.",
    cfSign: "توقيع هذا التقرير؟", cfSignBody: "التوقيع يختم هذا الإصدار باسمك. بعد التوقيع يلزم ملحق أو تعديل لأي تغيير.",
    cfRelease: "إصدار هذا التقرير؟", cfReleaseBody: "يستطيع المريض (والطبيب المحيل عند الربط) قراءته من الآن. التقرير الصادر لا يُصحَّح إلا بملحق أو تعديل.",
    cfVoid: "إلغاء هذا الرسم؟", cfVoidBody: "يُلغى الرسم ويُسجَّل مع سببك. لا يمكن إصدار فاتورة به بعد ذلك.",
    cfRevoke: "سحب هذا الرابط؟", cfRevokeBody: "يفقد كل من يملك الرابط الوصول فورًا.",
    cfDeactivate: "إيقاف هذا القالب؟", cfDeactivateBody: "لن يستطيع أطباء الأشعة اختياره. التقارير المكتوبة لا تتغير.",
    cfRepeat: "إعادة هذا الفحص؟", cfRepeatBody: "يُطلب تصوير جديد ويبقى الفحص غير المكتمل في السجل.",
    cfQcFail: "رفض فحص الجودة؟", cfQcFailBody: "تُرفض الصور ويلزم إعادة الفحص.",
    cfDisablePacs: "إيقاف الاتصال بالأرشيف؟", cfDisablePacsBody: "لن تُجلب الصور ولن تُرفق التقارير حتى يُفعَّل من جديد.",
    cfDisconnectDrive: "فصل Google Drive؟", cfDisconnectDriveBody: "يُسحب الإذن وتُلغى عمليات التصدير المنتظرة. تبقى الملفات الموجودة في Drive.",
    emptyBookings: "لا توجد حجوزات في هذا اليوم.", emptyBookingsHint: "اختر يومًا آخر أو أنشئ حجزًا لمريض.",
    emptyTech: "لا شيء بانتظار الفني.", emptyTechHint: "تظهر الفحوص هنا عند تسجيل وصول المريض.",
    emptyRad: "لا توجد تقارير بانتظارك.", emptyRadHint: "تظهر الفحوص هنا بعد اجتياز صورها فحص الجودة.",
    emptyCritical: "لا توجد نتائج حرجة.", emptyCriticalHint: "عندما يرفع طبيب الأشعة نتيجة حرجة تبقى هنا حتى يؤكد أحدهم استلامها.",
    emptyBilling: "لا توجد رسوم بعد.", emptyBillingHint: "يُنشأ الرسم عند دفع الحجز أو اكتمال الفحص.",
    emptyTemplates: "لا توجد قوالب بعد.", emptyTemplatesHint: "أنشئ القالب الأول أدناه ليبدأ منه أطباء الأشعة.",
    emptyOverview: "لا شيء يحتاج إلى متابعة.",
    uploadImages: "رفع الصور", uploadImagesHint: "DICOM أو PDF أو JPEG أو PNG حتى 512 ميغابايت.", findInArchive: "البحث عن الدراسة في الأرشيف", retryTransfer: "إعادة محاولة النقل",
    studyCheckAgain: "إعادة فحص الأرشيف", studyReview: "مراجعة الدراسة المعلقة", studySetAside: "استبعاد", studySetAsideBody: "تبقى الدراسة في الأرشيف وفي سجل التدقيق، ولا تُربط بهذا الفحص أبدًا.", studyPatientMismatch: "المريض في الأرشيف مختلف", studyPatientOk: "المريض مطابق", studySetAsideDone: "استُبعدت سابقًا", studyImages: "صورة", studyUnmatched: "دراسات بلا طلب", studyUnmatchedHint: "صور في الأرشيف اليوم رقم الطلب فيها لا يخص أي فحص هنا. صحح رقم الطلب على الجهاز أو في الأرشيف ثم استخدم البحث عن الدراسة.", studyUnmatchedNone: "لا توجد دراسات غير مطابقة اليوم.", studyUnmatchedUnsupported: "تحتاج هذه القائمة إلى اتصال بأرشيف يخص مركزك وحده.", studyNoAccession: "بلا رقم طلب",
    studyHoldNote: "الصور لا تطابق هذا المريض أو رقم الفحص. راجعها مع الأرشيف قبل الربط.", uploading: "جارٍ الرفع…", uploaded: "تم الرفع",
    licTitle: "تراخيص المنشأة", licHint: "تُسجَّل كما يحملها مركزك. تعرضها سوق كيورلي عند مراجعة إدراجك؛ ولا تتحقق كيورلي منها لدى الجهة المنظمة.",
    licNo: "رقم ترخيص المنشأة", licUntil: "ترخيص المنشأة سارٍ حتى", radNo: "رقم ترخيص الإشعاع", radUntil: "ترخيص الإشعاع سارٍ حتى", licSave: "حفظ التراخيص",
    licExpired: "منتهي", licExpiring: "ينتهي خلال 60 يومًا", licMissing: "غير مسجَّل", noBranches: "لا توجد فروع بعد.",
    showLog: "السجل التقني", loading: "جارٍ التحميل…", stepDraft: "مسودة", stepSigned: "موقَّع", stepReleased: "صادر", reportProgress: "مراحل التقرير",
    openCritical: "فتح النتائج الحرجة", booked: "الموعد",
    kpTitle: "الدفع الإلكتروني (كيورلي باي)", kpHint: "يدفع المريض عبر الرابط؛ ولا يُعدّ الحجز مدفوعًا إلا بعد تأكيد بوابة الدفع.", kpDeposit: "رابط العربون", kpFull: "رابط الدفع الكامل", kpLink: "رابط الدفع",
    kpRefund: "استرداد", kpNone: "لا يوجد دفع إلكتروني بعد.", cfKpRefund: "استرداد هذا الدفع الإلكتروني؟", cfKpRefundBody: "يُعاد المبلغ إلى وسيلة دفع المريض عبر كيورلي باي، ويظهر في الحجز بعد تأكيد البوابة.",
    kps_REQUIRES_METHOD: "بانتظار المريض", kps_REQUIRES_ACTION: "بانتظار المريض", kps_PROCESSING: "قيد المعالجة", kps_AUTHORIZED: "مُفوَّض", kps_SUCCEEDED: "مدفوع", kps_PARTIALLY_REFUNDED: "مسترد جزئيًا", kps_REFUNDED: "مسترد", kps_CANCELED: "ملغى", kps_FAILED: "فشل", kps_UNKNOWN: "قيد التحقق",
    kp_DEPOSIT: "عربون", kp_FULL: "دفع كامل", kpRefundAsked: "طُلب الاسترداد",
  },
};

/** One shared <dialog> for confirmations. Resolves true (or the reason text when `reason` is set) on confirm, null on cancel or Escape. Focus starts on the safe choice. */
export function confirmAction(tr, { title, body, confirmKey, danger = true, reason = false }) {
  const d = document.getElementById("confirmdialog"); const f = d.querySelector("form");
  d.querySelector("#cfh").textContent = tr(title); d.querySelector("#cfbody").textContent = tr(body);
  const ok = d.querySelector("#cfok"), no = d.querySelector("#cfno"), why = d.querySelector("#cfreason"), wrap = d.querySelector("#cfreasonwrap"), err = d.querySelector("#cferr");
  ok.textContent = tr(confirmKey); ok.className = danger ? "danger" : "primary"; no.textContent = tr("keepIt");
  wrap.hidden = !reason; why.required = !!reason; why.value = ""; err.textContent = ""; d.querySelector("#cfreasonlabel").textContent = tr("reasonRequired");
  return new Promise((resolve) => {
    const done = (v) => { f.removeEventListener("submit", onSubmit); no.removeEventListener("click", onNo); d.removeEventListener("cancel", onNo); if (d.open) d.close(); resolve(v); };
    const onSubmit = (e) => { e.preventDefault(); if (reason && why.value.trim().length < 3) { err.textContent = tr("reasonShort"); why.focus(); return; } done(reason ? why.value.trim() : true); };
    const onNo = (e) => { e?.preventDefault?.(); done(null); };
    f.addEventListener("submit", onSubmit); no.addEventListener("click", onNo); d.addEventListener("cancel", onNo);
    d.showModal(); (reason ? why : no).focus();
  });
}

/** Guidance instead of a blank panel: a short title, a hint, and optionally the next step as a button. */
export function emptyState(el, tr, titleKey, hintKey, action) {
  const box = el("div", undefined, "empty"); box.setAttribute("role", "status");
  box.append(el("p", tr(titleKey), "empty-title")); if (hintKey) box.append(el("p", tr(hintKey), "hint"));
  if (action) { const b = el("button", tr(action.key), "primary"); b.type = "button"; b.addEventListener("click", action.run); box.append(b); }
  return box;
}

/** Tabs: roving tabindex, arrows (direction-aware), Home and End, deep links (#overview ...) and back/forward. `select(tabEl)` shows a workspace. */
export function wireTabs(select) {
  const tabs = () => [...document.querySelectorAll("[role=tab][data-tab]")];
  const sync = () => { for (const t of tabs()) t.tabIndex = t.getAttribute("aria-selected") === "true" ? 0 : -1; };
  for (const t of tabs()) {
    t.setAttribute("aria-controls", t.dataset.tab); document.getElementById(t.dataset.tab)?.setAttribute("role", "tabpanel"); document.getElementById(t.dataset.tab)?.setAttribute("aria-labelledby", t.id || (t.id = `tab-${t.dataset.tab}`));
    t.addEventListener("keydown", (e) => {
      const list = tabs(); const i = list.indexOf(t); const rtl = document.documentElement.dir === "rtl";
      const next = { ArrowDown: i + 1, ArrowUp: i - 1, ArrowRight: rtl ? i - 1 : i + 1, ArrowLeft: rtl ? i + 1 : i - 1, Home: 0, End: list.length - 1 }[e.key];
      if (next === undefined) return; e.preventDefault(); const to = list[(next + list.length) % list.length]; to.focus(); to.click();
    });
    t.addEventListener("click", () => { if (location.hash !== `#${t.dataset.tab}`) history.pushState(null, "", `#${t.dataset.tab}`); sync(); });
  }
  // V4-P0-BRAND: `#kiorly-connect` (+ legacy `#kiorex-connect`) open the Integrations workspace where Connect lives.
  const CONNECT_HASH = { "#kiorly-connect": "integrations", "#kiorex-connect": "integrations", "#/kiorly-connect": "integrations", "#/kiorex-connect": "integrations" };
  const fromHash = () => {
    const alias = CONNECT_HASH[location.hash];
    const want = alias ? `#${alias}` : location.hash;
    const t = tabs().find((x) => `#${x.dataset.tab}` === want);
    if (t && t.getAttribute("aria-selected") !== "true") select(t);
    sync();
  };
  addEventListener("popstate", fromHash); fromHash(); sync();
}
