import { initIntegrations } from "./integrations.js";
import { initConnect } from "./connect-ui.js";
import { initTour } from "./kiorly-tour.js";
import { RADIOLOGY_TOUR, radiologyRoleOf } from "./tour-content.js";
import { initSchedule } from "./schedule.js";
import { initRis } from "./ris-ui.js";
import { initQuality } from "./quality-ui.js";
import { initOps } from "./ops-ui.js";
import { STRINGS, wireTabs, confirmAction } from "./ux.js";
import { setRollout, initialLang, readDevice, choose, selectable, dirOf, autonym, intl, money as fmtMoney, buildCatalogue, mountLanguageMenu, legacy, langLabel } from "./locale.js";
// Presentation only: every rule lives in the API. All server text is written with textContent only.
const T = {
  en: { title: "Kiorly Radiology", notDiag: "Preview image viewer: not for diagnostic use", signin: "Session", token: "Access token", save: "Use token", reception: "Reception", tech: "Technician", rad: "Radiologist", admin: "Configuration",
    newBooking: "New booking", create: "Create", claim: "Claim", worklist: "Worklist", refresh: "Refresh", content: "Report text", saveDraft: "Save draft", sign: "Sign (radiologists only)", release: "Release",
    config: "Configuration (versioned, audited)", reason: "Reason", apply: "Apply", marketplaceOn: "Marketplace listing on", result: "Last result", ready: "Ready", error: "Error" },
  ar: { title: "كيورلي للأشعة", notDiag: "عارض معاينة: غير مخصص للتشخيص", signin: "الجلسة", token: "رمز الدخول", save: "استخدم الرمز", reception: "الاستقبال", tech: "الفني", rad: "أخصائي الأشعة", admin: "الإعدادات",
    newBooking: "حجز جديد", create: "إنشاء", claim: "استلام إحالة", worklist: "قائمة العمل", refresh: "تحديث", content: "نص التقرير", saveDraft: "حفظ مسودة", sign: "توقيع (لأخصائيي الأشعة فقط)", release: "إصدار",
    config: "الإعدادات (بإصدارات ومراجعة)", reason: "السبب", apply: "تطبيق", marketplaceOn: "الظهور في السوق مفعّل", result: "آخر نتيجة", ready: "جاهز", error: "خطأ" },
};
Object.assign(T.en, STRINGS.en); Object.assign(T.ar, STRINGS.ar);
// Operations tab (S03 forms, S06 claims, S10 stock, S19 data requests): ops-ui.js
Object.assign(T.en, {
  ops: "Operations",
  opsHint: "Forms, insurance claims, stock and data requests. Every action is checked and recorded by the server.",
  frmTitle: "Digital forms",
  frmRef: "Form reference",
  frmKind: "Kind",
  frmTitleEn: "Title (English)",
  frmTitleAr: "Title (Arabic)",
  frmFields: "Questions (one per line: id | YES_NO or TEXT | English | Arabic | required)",
  frmSave: "Save draft",
  frmPublish: "Publish",
  frmRetire: "Retire",
  frmNone: "No forms yet.",
  frmSigned: "Needs a signature",
  st_DRAFT: "Draft",
  st_PUBLISHED: "Published",
  st_RETIRED: "Retired",
  clTitle: "Insurance claims",
  clNone: "No claims.",
  clTotal: "Total",
  clApproved: "Approved",
  clPaid: "Paid",
  clDenials: "Denials",
  ca_submit: "Submit",
  ca_review: "In review",
  ca_cancel: "Cancel",
  cs_DRAFT: "Draft",
  cs_SUBMITTED: "Submitted",
  cs_IN_REVIEW: "In review",
  cs_APPROVED: "Approved",
  cs_PARTIALLY_APPROVED: "Partly approved",
  cs_REJECTED: "Rejected",
  cs_PAID: "Paid",
  cs_CANCELLED: "Cancelled",
  skTitle: "Stock",
  skSku: "Item code",
  skQty: "Quantity",
  skLot: "Lot number",
  skExpires: "Expires on",
  skLocation: "Location",
  skReceive: "Receive",
  skExpire: "Write off expired lots",
  skOnHand: "On hand",
  skNear: "Expiring soon",
  skReorder: "Reorder",
  skNone: "Nothing here.",
  dsTitle: "Data requests",
  dsPatient: "Patient key",
  dsKind: "Request",
  dsReceive: "Record request",
  dsNone: "No data requests.",
  dsDue: "Due",
  dsOverdue: "Overdue",
  dk_ACCESS: "Access",
  dk_PORTABILITY: "Portability",
  dk_CORRECTION: "Correction",
  dk_ERASURE: "Erasure",
  dk_OBJECTION: "Objection",
  ds_RECEIVED: "Received",
  ds_IDENTITY_VERIFIED: "Identity verified",
  ds_IN_PROGRESS: "In progress",
  ds_FULFILLED: "Fulfilled",
  ds_PARTIALLY_FULFILLED: "Partly fulfilled",
  ds_REFUSED: "Refused",
  ds_WITHDRAWN: "Withdrawn",
  dsVerify: "Identity checked",
  dsStart: "Start",
  dsExport: "Export file",
  dsIdMethod: "How identity was checked",
  rvTitle: "Patient reviews on Kiorly",
  rvHint: "Reviews patients left for this centre on Kiorly. Your reply is public on the centre's profile; do not mention health details.",
  rvNone: "No reviews yet.",
  rvNotConfigured: "Replies to Kiorly reviews are not set up on this server yet.",
  rvPending: "The comment is waiting for moderation.",
  rvYourReply: "Your reply",
  rvReply: "Reply",
  rvSend: "Send reply",
  rvEdit: "Update reply",
  rvRephrase: "Kiorly asks you to rephrase this reply.",
});
Object.assign(T.ar, {
  ops: "العمليات",
  opsHint: "النماذج ومطالبات التأمين والمخزون وطلبات البيانات. يتحقق الخادم من كل إجراء ويسجله.",
  frmTitle: "النماذج الرقمية",
  frmRef: "مرجع النموذج",
  frmKind: "النوع",
  frmTitleEn: "العنوان (بالإنجليزية)",
  frmTitleAr: "العنوان (بالعربية)",
  frmFields: "الأسئلة (سطر لكل سؤال: المعرف | YES_NO أو TEXT | بالإنجليزية | بالعربية | required)",
  frmSave: "حفظ المسودة",
  frmPublish: "نشر",
  frmRetire: "إيقاف",
  frmNone: "لا توجد نماذج بعد.",
  frmSigned: "يحتاج إلى توقيع",
  st_DRAFT: "مسودة",
  st_PUBLISHED: "منشور",
  st_RETIRED: "موقوف",
  clTitle: "مطالبات التأمين",
  clNone: "لا توجد مطالبات.",
  clTotal: "الإجمالي",
  clApproved: "المعتمد",
  clPaid: "المدفوع",
  clDenials: "المرفوض",
  ca_submit: "إرسال",
  ca_review: "قيد المراجعة",
  ca_cancel: "إلغاء",
  cs_DRAFT: "مسودة",
  cs_SUBMITTED: "مُرسلة",
  cs_IN_REVIEW: "قيد المراجعة",
  cs_APPROVED: "معتمدة",
  cs_PARTIALLY_APPROVED: "معتمدة جزئيًا",
  cs_REJECTED: "مرفوضة",
  cs_PAID: "مدفوعة",
  cs_CANCELLED: "ملغاة",
  skTitle: "المخزون",
  skSku: "رمز الصنف",
  skQty: "الكمية",
  skLot: "رقم التشغيلة",
  skExpires: "تاريخ الانتهاء",
  skLocation: "الموقع",
  skReceive: "استلام",
  skExpire: "شطب التشغيلات المنتهية",
  skOnHand: "المتوفر",
  skNear: "تنتهي قريبًا",
  skReorder: "إعادة الطلب",
  skNone: "لا يوجد شيء هنا.",
  dsTitle: "طلبات البيانات",
  dsPatient: "مفتاح المريض",
  dsKind: "الطلب",
  dsReceive: "تسجيل الطلب",
  dsNone: "لا توجد طلبات بيانات.",
  dsDue: "الموعد",
  dsOverdue: "متأخر",
  dk_ACCESS: "الاطلاع",
  dk_PORTABILITY: "النقل",
  dk_CORRECTION: "التصحيح",
  dk_ERASURE: "المحو",
  dk_OBJECTION: "الاعتراض",
  ds_RECEIVED: "مستلم",
  ds_IDENTITY_VERIFIED: "تم التحقق من الهوية",
  ds_IN_PROGRESS: "قيد التنفيذ",
  ds_FULFILLED: "منفَّذ",
  ds_PARTIALLY_FULFILLED: "منفَّذ جزئيًا",
  ds_REFUSED: "مرفوض",
  ds_WITHDRAWN: "مسحوب",
  dsVerify: "تم التحقق من الهوية",
  dsStart: "بدء",
  dsExport: "ملف التصدير",
  dsIdMethod: "طريقة التحقق من الهوية",
  rvTitle: "تقييمات المرضى على Kiorly",
  rvHint: "تقييمات تركها المرضى لهذا المركز على Kiorly. ردك يظهر للعامة على صفحة المركز؛ لا تذكر أي تفاصيل صحية.",
  rvNone: "لا توجد تقييمات بعد.",
  rvNotConfigured: "الرد على تقييمات Kiorly غير مُعدّ على هذا الخادم بعد.",
  rvPending: "التعليق في انتظار المراجعة.",
  rvYourReply: "ردك",
  rvReply: "الرد",
  rvSend: "إرسال الرد",
  rvEdit: "تحديث الرد",
  rvRephrase: "تطلب Kiorly إعادة صياغة هذا الرد.",
});
// "My Website" menu entry (provider website workspace)
Object.assign(T.en, { myWebsite: "My Website" });
Object.assign(T.ar, { myWebsite: "موقعي الإلكتروني" });
Object.assign(T.en, {
  patients: "Patients", ptTitle: "Find or register a patient", ptHint: "Look up first: a shared phone number alone is not the same person. Nothing is merged or linked automatically.",
  ptName: "Full name", ptDob: "Date of birth", ptSex: "Sex", ptSexNone: "Not stated", ptF: "Female", ptM: "Male", ptPhone: "Phone", ptNid: "National ID",
  ptLookup: "Look up", ptRegister: "Register new patient", ptMatches: "Possible existing patients", ptNone: "No existing patient matches.", ptUse: "Use this patient",
  regType: "Registration type", regRoutine: "Routine", regDependent: "Dependent (with guardian)", regIntl: "International patient", regGuardian: "Guardian name", regRelation: "Relationship", rel_PARENT: "Parent", rel_LEGAL_GUARDIAN: "Legal guardian", rel_CAREGIVER: "Caregiver", regPassport: "Passport number (only the last 4 are kept)", regCountry: "Issuing country code", e_REGISTRATION_INCOMPLETE: "This registration type is missing details.",
  ptNeed: "Name, date of birth and sex are needed to register.", ptRegistered: "Patient registered", ptFilled: "Details filled from the passport. Review them, then register.",
  ppTitle: "Kiorly Passport", ppHint: "Ask the patient to show their Kiorly Passport code. The patient approves on their own phone; you only receive what they allow.",
  ppToken: "Code text", ppRead: "Read code", ppCamera: "Scan with camera", ppWaiting: "Waiting for the patient to approve on their phone...", ppGranted: "Shared by the patient", ppNotGranted: "Not shared",
  ppLink: "Link this patient", ppFill: "Fill the form from the passport", ppLinked: "Linked to this Kiorly marketplace patient", ppLinkedDone: "Patient linked", ppNever: "Matching never links or merges by itself: you choose.",
  ppDENIED: "The patient declined.", ppEXPIRED: "The request expired.", ppREVOKED: "The patient withdrew the share.", ppALREADY_DELIVERED: "These details were already delivered. Scan a new code.",
  ppDependant: "Dependant", ppGuardian: "Phone belongs to the patient's guardian.", ppAgree: "agree", ppDisagree: "differ",
  f_name: "Name", f_dob: "Date of birth", f_sex: "Sex", f_phone: "Phone", f_nationalIdLast4: "National ID (last 4)",
  o_VERIFIED_EXISTING: "Same person", o_POSSIBLE_MATCH: "Possible match", o_CONFLICT: "Conflicting details", o_NO_MATCH: "No match", o_INSUFFICIENT_INFO: "Not enough details",
  a_nationalId: "National ID", a_mobile: "Phone", a_name: "Name", a_dob: "Date of birth", a_sex: "Sex",
  e_PASSPORT_TOKEN_INVALID: "This is not a valid Kiorly Passport code.", e_PASSPORT_TOKEN_EXPIRED: "This code has expired. Ask the patient to show a new one.", e_PASSPORT_TOKEN_REPLAYED: "This code was already used. Ask the patient to show a new one.",
  e_PASSPORT_TOKEN_REVOKED: "The patient cancelled this code. Ask for a new one.", e_PASSPORT_WRONG_SCOPE: "This code was made for a different provider.", e_PASSPORT_WRONG_PURPOSE: "This code was made for a different purpose.",
  e_PASSPORT_GRANT_REQUIRED: "The patient has not shared their identity with this centre yet.", e_PASSPORT_SUBJECT_UNAVAILABLE: "The person behind this code is no longer available.", e_PASSPORT_APPROVAL_NOT_FOUND: "This approval request was not found.",
  e_PASSPORT_DISABLED: "The Kiorly Passport is switched off. Register the patient manually.", e_PASSPORT_NOT_AVAILABLE: "The Kiorly Passport is not available right now. Register the patient manually.", e_PASSPORT_RATE_LIMITED: "Too many scans. Wait a minute and try again.",
  e_PASSPORT_UNREACHABLE: "Kiorly could not be reached. Register the patient manually or try again.", e_PASSPORT_NOT_CONNECTED: "This centre is not connected to Kiorly yet.", e_PASSPORT_REFUSED: "Kiorly refused this request.",
  e_PASSPORT_REF_ALREADY_LINKED: "This Kiorly marketplace patient is already linked to a patient here. Open that record.", e_PATIENT_LINKED_TO_OTHER_PASSPORT: "This patient is already linked to a different Kiorly marketplace patient.",
  e_PATIENT_ALREADY_EXISTS: "A matching patient is already registered. Link that patient instead.", e_DUPLICATE_SUSPECTED: "A patient with the same date of birth and phone exists. Check the list above.", e_PATIENT_MATCH_CONFIRMATION_REQUIRED: "A patient with this phone, name and date of birth already exists. Check their identity document, then confirm below.", ptSamePerson: "Same person", ptSameTitle: "Use the existing record?", ptSameBody: "Confirm only after checking the identity document. Twins and family members can share a phone, a name and a date of birth.", ptReused: "Existing record used",
  e_NATIONAL_ID_INVALID: "This is not a valid Egyptian National ID.", e_FORBIDDEN: "You do not have permission for this.", e_UNAUTHENTICATED: "Enter a valid access token first.", e_DOB_INVALID: "Enter a valid date of birth.", e_PATIENT_INCOMPLETE: "Name, date of birth and sex are needed to register this patient.",
});
Object.assign(T.ar, {
  patients: "المرضى", ptTitle: "البحث عن مريض أو تسجيله", ptHint: "ابحث أولًا: الهاتف المشترك وحده لا يعني نفس الشخص. لا يتم أي دمج أو ربط تلقائيًا.",
  ptName: "الاسم الكامل", ptDob: "تاريخ الميلاد", ptSex: "النوع", ptSexNone: "غير محدد", ptF: "أنثى", ptM: "ذكر", ptPhone: "الهاتف", ptNid: "الرقم القومي",
  ptLookup: "بحث", ptRegister: "تسجيل مريض جديد", ptMatches: "مرضى محتملون موجودون", ptNone: "لا يوجد مريض مطابق.", ptUse: "استخدم هذا المريض",
  regType: "نوع التسجيل", regRoutine: "عادي", regDependent: "تابع (مع ولي أمر)", regIntl: "مريض أجنبي", regGuardian: "اسم ولي الأمر", regRelation: "صلة القرابة", rel_PARENT: "والد/والدة", rel_LEGAL_GUARDIAN: "ولي أمر قانوني", rel_CAREGIVER: "مقدم رعاية", regPassport: "رقم جواز السفر (تُحفظ آخر 4 أرقام فقط)", regCountry: "رمز بلد الإصدار", e_REGISTRATION_INCOMPLETE: "بيانات هذا النوع من التسجيل غير مكتملة.",
  ptNeed: "الاسم وتاريخ الميلاد والنوع مطلوبة للتسجيل.", ptRegistered: "تم تسجيل المريض", ptFilled: "تمت تعبئة البيانات من الجواز. راجعها ثم سجّل.",
  ppTitle: "جواز كيورلي", ppHint: "اطلب من المريض إظهار رمز جواز كيورلي. يوافق المريض من هاتفه ولا تصلك إلا البيانات التي يسمح بها.",
  ppToken: "نص الرمز", ppRead: "قراءة الرمز", ppCamera: "مسح بالكاميرا", ppWaiting: "في انتظار موافقة المريض على هاتفه...", ppGranted: "ما شاركه المريض", ppNotGranted: "غير مشارَك",
  ppLink: "ربط هذا المريض", ppFill: "تعبئة النموذج من الجواز", ppLinked: "مرتبط بهذا المريض في كيورلي", ppLinkedDone: "تم ربط المريض", ppNever: "المطابقة لا تربط ولا تدمج تلقائيًا: القرار لك.",
  ppDENIED: "رفض المريض.", ppEXPIRED: "انتهت صلاحية الطلب.", ppREVOKED: "سحب المريض المشاركة.", ppALREADY_DELIVERED: "تم تسليم هذه البيانات من قبل. امسح رمزًا جديدًا.",
  ppDependant: "تابع", ppGuardian: "الهاتف يخص ولي أمر المريض.", ppAgree: "متطابق", ppDisagree: "مختلف",
  f_name: "الاسم", f_dob: "تاريخ الميلاد", f_sex: "النوع", f_phone: "الهاتف", f_nationalIdLast4: "الرقم القومي (آخر 4)",
  o_VERIFIED_EXISTING: "نفس الشخص", o_POSSIBLE_MATCH: "تطابق محتمل", o_CONFLICT: "بيانات متعارضة", o_NO_MATCH: "لا تطابق", o_INSUFFICIENT_INFO: "بيانات غير كافية",
  a_nationalId: "الرقم القومي", a_mobile: "الهاتف", a_name: "الاسم", a_dob: "تاريخ الميلاد", a_sex: "النوع",
  e_PASSPORT_TOKEN_INVALID: "هذا الرمز ليس رمز جواز كيورلي صالحًا.", e_PASSPORT_TOKEN_EXPIRED: "انتهت صلاحية هذا الرمز. اطلب من المريض إظهار رمز جديد.", e_PASSPORT_TOKEN_REPLAYED: "تم استخدام هذا الرمز من قبل. اطلب من المريض إظهار رمز جديد.",
  e_PASSPORT_TOKEN_REVOKED: "ألغى المريض هذا الرمز. اطلب رمزًا جديدًا.", e_PASSPORT_WRONG_SCOPE: "هذا الرمز مخصص لجهة أخرى.", e_PASSPORT_WRONG_PURPOSE: "هذا الرمز مخصص لغرض آخر.",
  e_PASSPORT_GRANT_REQUIRED: "لم يشارك المريض هويته مع هذا المركز بعد.", e_PASSPORT_SUBJECT_UNAVAILABLE: "الشخص المرتبط بهذا الرمز لم يعد متاحًا.", e_PASSPORT_APPROVAL_NOT_FOUND: "لم يتم العثور على طلب الموافقة.",
  e_PASSPORT_DISABLED: "جواز كيورلي متوقف حاليًا. سجّل المريض يدويًا.", e_PASSPORT_NOT_AVAILABLE: "جواز كيورلي غير متاح الآن. سجّل المريض يدويًا.", e_PASSPORT_RATE_LIMITED: "محاولات مسح كثيرة. انتظر دقيقة ثم حاول مجددًا.",
  e_PASSPORT_UNREACHABLE: "تعذّر الاتصال بكيورلي. سجّل المريض يدويًا أو حاول مجددًا.", e_PASSPORT_NOT_CONNECTED: "هذا المركز غير متصل بكيورلي بعد.", e_PASSPORT_REFUSED: "رفضت كيورلي هذا الطلب.",
  e_PASSPORT_REF_ALREADY_LINKED: "هذا المريض مرتبط بالفعل بمريض هنا. افتح ذلك السجل.", e_PATIENT_LINKED_TO_OTHER_PASSPORT: "هذا المريض مرتبط بالفعل بمريض آخر في كيورلي.",
  e_PATIENT_ALREADY_EXISTS: "يوجد مريض مطابق مسجل بالفعل. اربط ذلك المريض بدلًا من إنشاء سجل جديد.", e_DUPLICATE_SUSPECTED: "يوجد مريض بنفس تاريخ الميلاد والهاتف. راجع القائمة أعلاه.", e_PATIENT_MATCH_CONFIRMATION_REQUIRED: "يوجد مريض بنفس الهاتف والاسم وتاريخ الميلاد. تحقّق من إثبات الهوية ثم أكّد أدناه.", ptSamePerson: "نفس الشخص", ptSameTitle: "استخدام السجل الموجود؟", ptSameBody: "أكّد فقط بعد مراجعة إثبات الهوية. قد يتشارك التوائم وأفراد الأسرة الهاتف والاسم وتاريخ الميلاد.", ptReused: "تم استخدام السجل الموجود",
  e_NATIONAL_ID_INVALID: "الرقم القومي غير صالح.", e_FORBIDDEN: "ليس لديك صلاحية لهذا الإجراء.", e_UNAUTHENTICATED: "أدخل رمز دخول صالحًا أولًا.", e_DOB_INVALID: "أدخل تاريخ ميلاد صحيحًا.", e_PATIENT_INCOMPLETE: "الاسم وتاريخ الميلاد والنوع مطلوبة لتسجيل هذا المريض.",
});
Object.assign(T.en, {
  integrations: "Integrations", ixPacsTitle: "PACS (DICOMweb)", ixPacsHint: "Connect this centre's image archive. Passwords and keys are never typed here. Store them once as secrets below and refer to them by name, for example secret://pacs-password.",
  ixFlagOn: "Feature on", ixFlagOff: "Feature off", ixFlagOffHint: "This feature is switched off for your organisation. Ask Kiorly to enable it.", ixNotConfigured: "Not configured", ixEnabled: "Enabled", ixDisabled: "Disabled",
  ixLastTest: "Last test", ixOk: "OK", ixFailed: "Failed", ixBaseUrl: "DICOMweb address (HTTPS)", ixAuth: "Authentication", ixAuthBasic: "Username and password", ixAuthBearer: "Bearer token", ixAuthNone: "None (local only)",
  ixUserRef: "Username secret", ixPassRef: "Password secret", ixTokenRef: "Token secret", ixCaRef: "Server certificate authority secret (optional)", ixCertRef: "Client certificate secret (optional)", ixKeyRef: "Client key secret (optional)",
  ixTimeout: "Timeout (milliseconds)", ixViewer: "Viewer address template", ixAutoAttach: "Attach released reports to the archive automatically", ixEnable: "Enable this connection", ixSave: "Save", ixTest: "Test connection", ixDisable: "Disable",
  ixSecrets: "Secrets (write-only)", ixSecretHint: "A value can be replaced but never read back.", ixSecretName: "Secret name", ixSecretValue: "Secret value", ixSecretStore: "Store secret", ixSecretNone: "No secrets stored.", ixSecretStored: "Stored as", ixDelete: "Delete",
  ixStudyTools: "Study, viewer and report", ixExamId: "Examination ID", ixReportId: "Report ID", ixSync: "Find study in the archive", ixStudy: "Study status", ixLaunch: "Open viewer", ixAttach: "Attach report to archive",
  ixViewerNote: "The viewer is a preview, not for diagnostic use.", ixAttachments: "Report attach-back queue", ixRetry: "Retry", ixNone: "Nothing here yet.", ixSaved: "Saved", ixDone: "Done",
  ixa_PENDING: "Waiting", ixa_DONE: "Attached", ixa_FAILED: "Retrying", ixa_DEAD: "Needs attention", ixa_CANCELLED: "Cancelled",
  ixDriveTitle: "Google Drive export", ixDriveHint: "Send released reports and images to a folder in your own Google Drive. Kiorly can only see the files it creates there.", ixDriveOff: "Google Drive is not configured on this server yet.", ixTestMode: "TEST MODE. No real Google account is used.",
  ixConsentTitle: "Consent", ixConsentText: "I confirm that I am authorised to share this centre's patient reports and images with the Google Drive account I sign in with. I understand that Kiorly creates its own folder there, that exported files stay in my Drive if I disconnect, and that I can disconnect at any time.",
  ixConsentCheck: "I have read and agree", ixConsentGiven: "Consent recorded", ixConnect: "Connect Google Drive", ixConnected: "Google Drive connected.", ixDisconnect: "Disconnect and revoke access", ixDisconnected: "Disconnected. Nothing more will be sent.",
  ixFolder: "Folder", ixAutoExport: "Export each released report automatically", ixSourceId: "Report ID or examination ID", ixExportReport: "Export report", ixExportImages: "Export images", ixQueued: "Queued.", ixExports: "Exports",
  ixds_NOT_CONNECTED: "Not connected", ixds_CONNECTED: "Connected", ixds_DISABLED: "Disconnected", ixds_AUTH_LOST: "Connection lost. Connect again",
  ixe_PENDING: "Waiting", ixe_UPLOADING: "Uploading", ixe_FAILED: "Retrying", ixe_DONE: "Done", ixe_DEAD: "Needs attention", ixe_CANCELLED: "Cancelled",
  e_FEATURE_DISABLED: "This feature is switched off for your organisation.", e_SECRET_REF_INVALID: "Use a secret reference such as secret://name, never the value itself.", e_SECRET_NOT_FOUND: "A referenced secret does not exist yet. Store it first.",
  e_SECRETS_NOT_CONFIGURED: "The secret store is not configured on this server.", e_PACS_CONFIG: "The connection settings are not acceptable (HTTPS, host and references are checked).", e_PACS_AUTH: "The archive rejected the credentials.",
  e_PACS_TIMEOUT: "The archive did not answer in time.", e_PACS_TLS: "The archive's certificate is not trusted.", e_PACS_UNAVAILABLE: "The archive cannot be reached.", e_PACS_NOT_FOUND: "Not found in the archive.", e_PACS_REJECTED: "The archive refused the request.",
  e_DRIVE_NOT_CONFIGURED: "Google Drive is not configured on this server yet.", e_DRIVE_NOT_CONNECTED: "Google Drive is not connected.", e_CONSENT_REQUIRED: "Tick the consent box to continue.", e_NO_STUDY: "There is no matched study for this examination yet.",
  e_REPORT_NOT_RELEASED: "Only released reports can be sent.", e_VIEWER_NOT_CONFIGURED: "No viewer address is configured.", e_REASON_REQUIRED: "A reason is required.", e_INVALID_INPUT: "Check the values and try again.", e_STUDY_NOT_ON_HOLD: "This examination is no longer on hold.", e_STUDY_REJECTED_FOR_EXAM: "That study was set aside for this examination.", e_DATE_INVALID: "Enter a valid date.", e_DRIVE_FORBIDDEN: "Google did not grant exactly the limited access that Kiorly asks for.",
  e_DRIVE_QUOTA_EXCEEDED: "The Google Drive is full.", e_DRIVE_AUTH_REVOKED: "Google access was withdrawn. Connect again.", e_DRIVE_RATE_LIMITED: "Google asked us to slow down. It will retry.", e_DRIVE_TRANSIENT: "Google Drive could not be reached. It will retry.", e_DRIVE_CONSENT_DENIED: "Google access was not granted.", e_OAUTH_STATE_INVALID: "This sign-in link was already used or is not valid. Start again.", e_OAUTH_STATE_EXPIRED: "The sign-in took too long. Start again.",
});
Object.assign(T.ar, {
  integrations: "التكاملات", ixPacsTitle: "نظام PACS (DICOMweb)", ixPacsHint: "اربط أرشيف صور المركز. لا تُكتب كلمات المرور والمفاتيح هنا. احفظها مرة واحدة كأسرار أدناه وأشِر إليها بالاسم، مثل secret://pacs-password.",
  ixFlagOn: "الخدمة مفعّلة", ixFlagOff: "الخدمة متوقفة", ixFlagOffHint: "هذه الخدمة غير مفعّلة لمؤسستك. اطلب من كيورلي تفعيلها.", ixNotConfigured: "غير مضبوط", ixEnabled: "مفعّل", ixDisabled: "متوقف",
  ixLastTest: "آخر اختبار", ixOk: "ناجح", ixFailed: "فشل", ixBaseUrl: "عنوان DICOMweb (‏HTTPS)", ixAuth: "المصادقة", ixAuthBasic: "اسم مستخدم وكلمة مرور", ixAuthBearer: "رمز وصول", ixAuthNone: "بدون (محلي فقط)",
  ixUserRef: "سر اسم المستخدم", ixPassRef: "سر كلمة المرور", ixTokenRef: "سر الرمز", ixCaRef: "سر جهة إصدار شهادة الخادم (اختياري)", ixCertRef: "سر شهادة العميل (اختياري)", ixKeyRef: "سر مفتاح العميل (اختياري)",
  ixTimeout: "المهلة (بالمللي ثانية)", ixViewer: "قالب عنوان العارض", ixAutoAttach: "إرفاق التقارير المعتمدة بالأرشيف تلقائيًا", ixEnable: "تفعيل هذا الاتصال", ixSave: "حفظ", ixTest: "اختبار الاتصال", ixDisable: "إيقاف",
  ixSecrets: "الأسرار (للكتابة فقط)", ixSecretHint: "يمكن استبدال القيمة لكن لا يمكن قراءتها مرة أخرى.", ixSecretName: "اسم السر", ixSecretValue: "قيمة السر", ixSecretStore: "حفظ السر", ixSecretNone: "لا توجد أسرار محفوظة.", ixSecretStored: "تم الحفظ باسم", ixDelete: "حذف",
  ixStudyTools: "الدراسة والعارض والتقرير", ixExamId: "رقم الفحص", ixReportId: "رقم التقرير", ixSync: "البحث عن الدراسة في الأرشيف", ixStudy: "حالة الدراسة", ixLaunch: "فتح العارض", ixAttach: "إرفاق التقرير بالأرشيف",
  ixViewerNote: "العارض للمعاينة فقط وغير مخصص للتشخيص.", ixAttachments: "قائمة إرفاق التقارير", ixRetry: "إعادة المحاولة", ixNone: "لا شيء هنا بعد.", ixSaved: "تم الحفظ", ixDone: "تم",
  ixa_PENDING: "بالانتظار", ixa_DONE: "تم الإرفاق", ixa_FAILED: "إعادة المحاولة", ixa_DEAD: "يحتاج إلى تدخل", ixa_CANCELLED: "ملغى",
  ixDriveTitle: "التصدير إلى جوجل درايف", ixDriveHint: "أرسل التقارير والصور المعتمدة إلى مجلد في حساب جوجل درايف الخاص بك. لا يرى كيورلي إلا الملفات التي ينشئها هناك.", ixDriveOff: "جوجل درايف غير مضبوط على هذا الخادم بعد.", ixTestMode: "وضع الاختبار. لا يُستخدم حساب جوجل حقيقي.",
  ixConsentTitle: "الموافقة", ixConsentText: "أقرّ بأنني مخوّل بمشاركة تقارير وصور مرضى هذا المركز مع حساب جوجل درايف الذي أسجّل به الدخول. وأفهم أن كيورلي ينشئ مجلدًا خاصًا به هناك، وأن الملفات المصدّرة تبقى في حسابي إذا قطعت الاتصال، وأنني أستطيع قطع الاتصال في أي وقت.",
  ixConsentCheck: "قرأت وأوافق", ixConsentGiven: "تم تسجيل الموافقة", ixConnect: "ربط جوجل درايف", ixConnected: "تم ربط جوجل درايف.", ixDisconnect: "قطع الاتصال وإلغاء الصلاحية", ixDisconnected: "تم قطع الاتصال. لن يُرسل شيء بعد الآن.",
  ixFolder: "المجلد", ixAutoExport: "تصدير كل تقرير معتمد تلقائيًا", ixSourceId: "رقم التقرير أو رقم الفحص", ixExportReport: "تصدير التقرير", ixExportImages: "تصدير الصور", ixQueued: "أُضيف إلى القائمة.", ixExports: "عمليات التصدير",
  ixds_NOT_CONNECTED: "غير مرتبط", ixds_CONNECTED: "مرتبط", ixds_DISABLED: "تم قطع الاتصال", ixds_AUTH_LOST: "انقطع الاتصال. اربط من جديد",
  ixe_PENDING: "بالانتظار", ixe_UPLOADING: "جارٍ الرفع", ixe_FAILED: "إعادة المحاولة", ixe_DONE: "تم", ixe_DEAD: "يحتاج إلى تدخل", ixe_CANCELLED: "ملغى",
  e_FEATURE_DISABLED: "هذه الخدمة غير مفعّلة لمؤسستك.", e_SECRET_REF_INVALID: "استخدم مرجع سر مثل secret://name وليس القيمة نفسها.", e_SECRET_NOT_FOUND: "أحد الأسرار المشار إليها غير موجود بعد. احفظه أولًا.",
  e_SECRETS_NOT_CONFIGURED: "مخزن الأسرار غير مضبوط على هذا الخادم.", e_PACS_CONFIG: "إعدادات الاتصال غير مقبولة (يتم فحص HTTPS والمضيف والمراجع).", e_PACS_AUTH: "رفض الأرشيف بيانات الدخول.",
  e_PACS_TIMEOUT: "لم يستجب الأرشيف في الوقت المحدد.", e_PACS_TLS: "شهادة الأرشيف غير موثوقة.", e_PACS_UNAVAILABLE: "تعذّر الوصول إلى الأرشيف.", e_PACS_NOT_FOUND: "غير موجود في الأرشيف.", e_PACS_REJECTED: "رفض الأرشيف الطلب.",
  e_DRIVE_NOT_CONFIGURED: "جوجل درايف غير مضبوط على هذا الخادم بعد.", e_DRIVE_NOT_CONNECTED: "جوجل درايف غير مرتبط.", e_CONSENT_REQUIRED: "ضع علامة على مربع الموافقة للمتابعة.", e_NO_STUDY: "لا توجد دراسة مطابقة لهذا الفحص بعد.",
  e_REPORT_NOT_RELEASED: "لا يمكن إرسال إلا التقارير المعتمدة.", e_VIEWER_NOT_CONFIGURED: "لم يتم ضبط عنوان للعارض.", e_REASON_REQUIRED: "السبب مطلوب.", e_INVALID_INPUT: "تحقّق من القيم ثم أعد المحاولة.", e_STUDY_NOT_ON_HOLD: "لم يعد هذا الفحص معلّقًا.", e_STUDY_REJECTED_FOR_EXAM: "هذه الدراسة استُبعدت من هذا الفحص.", e_DATE_INVALID: "أدخل تاريخًا صحيحًا.", e_DRIVE_FORBIDDEN: "لم تمنح جوجل الصلاحية المحدودة التي يطلبها كيورلي بالضبط.",
  e_DRIVE_QUOTA_EXCEEDED: "مساحة جوجل درايف ممتلئة.", e_DRIVE_AUTH_REVOKED: "تم سحب صلاحية جوجل. اربط من جديد.", e_DRIVE_RATE_LIMITED: "طلبت جوجل التمهل. ستتم إعادة المحاولة.", e_DRIVE_TRANSIENT: "تعذّر الوصول إلى جوجل درايف. ستتم إعادة المحاولة.", e_DRIVE_CONSENT_DENIED: "لم يتم منح الوصول من جوجل.", e_OAUTH_STATE_INVALID: "رابط تسجيل الدخول هذا مستخدم من قبل أو غير صالح. ابدأ من جديد.", e_OAUTH_STATE_EXPIRED: "استغرق تسجيل الدخول وقتًا طويلًا. ابدأ من جديد.",
});
Object.assign(T.en, {
  schedule: "Schedule", schedTitle: "Day schedule", schedDate: "Date", schedShow: "Show day", schedNone: "No bookings on this day.", schedLoaded: "Showing", schedEquip: "Equipment", schedTime: "Time", schedModality: "Modality", schedState: "Status", schedBad: "Choose a valid date.",
  tplLabel: "Report layout", tplHint: "A layout only adds empty section headings. The findings are always written by the radiologist.", tplNone: "Blank", tplGeneral: "General", tplChest: "Chest", tplMsk: "Bones and joints", tplAbd: "Abdomen and pelvis", tplNeuro: "Head and spine",
  tplTechnique: "Technique", tplComparison: "Comparison", tplFindings: "Findings", tplImpression: "Impression", tplRegion: "Region examined", tplReplace: "Replace the text in the box with this layout?",
});
Object.assign(T.ar, {
  schedule: "الجدول", schedTitle: "جدول اليوم", schedDate: "التاريخ", schedShow: "عرض اليوم", schedNone: "لا توجد حجوزات في هذا اليوم.", schedLoaded: "عرض", schedEquip: "الجهاز", schedTime: "الوقت", schedModality: "نوع الفحص", schedState: "الحالة", schedBad: "اختر تاريخًا صحيحًا.",
  tplLabel: "نموذج التقرير", tplHint: "النموذج يضيف عناوين أقسام فارغة فقط. تُكتب النتائج دائمًا بواسطة أخصائي الأشعة.", tplNone: "فارغ", tplGeneral: "عام", tplChest: "الصدر", tplMsk: "العظام والمفاصل", tplAbd: "البطن والحوض", tplNeuro: "الرأس والعمود الفقري",
  tplTechnique: "التقنية", tplComparison: "المقارنة", tplFindings: "النتائج", tplImpression: "الانطباع", tplRegion: "المنطقة المفحوصة", tplReplace: "هل تريد استبدال النص بهذا النموذج؟",
});
Object.assign(T.en, {
  acknowledge: "Acknowledge",
  acknowledged: "Acknowledged",
  acqDone: "Acquisition complete",
  acqIncomplete: "Mark incomplete",
  actions: "Actions",
  active: "Active",
  inactive: "Inactive",
  addendum: "Addendum",
  amendment: "Amendment",
  advanced: "Advanced configuration",
  aeTitle: "DICOM AE title",
  allClear: "Nothing needs attention.",
  amend: "Amend or add addendum",
  amount: "Amount",
  approve: "Approve",
  aud_PATIENT: "The patient",
  aud_REFERRER: "The referring clinician",
  aud_THIRD_PARTY: "Another party",
  audience: "Who",
  b_LEGAL_REQUIREMENT: "Legal requirement",
  b_PATIENT_REQUEST: "The patient asked",
  b_REFERRING_CLINICIAN_OF_RECORD: "Referring clinician of record",
  basis: "Consent basis",
  billTitle: "Charges and invoices",
  billing: "Billing",
  bkHint: "Drag a booking to another time or machine, or select it and use Move. The server checks everything.",
  bkNew: "New booking",
  bkTitle: "Bookings",
  bookingsCount: "bookings",
  cancel: "Cancel",
  chCall: "Phone call",
  chPush: "App notification",
  chSms: "SMS",
  checkIn: "Check in",
  close: "Close",
  comment: "Comment",
  confirm: "Confirm",
  consentBy: "Who gave consent",
  createLink: "Create link",
  critChannels: "Channels (a phone or SMS fallback is required)",
  critDesc: "What was found",
  critEscalate: "Escalate to (user ID)",
  critHint: "Every critical result stays here until someone acknowledges it. Unacknowledged results escalate automatically; past the last step a person must phone.",
  critMinutes: "Acknowledge within (minutes)",
  critPhone: "Phone now",
  critResponsible: "Responsible clinician (user ID)",
  critSent: "Critical result sent.",
  critSentPartly: "Sent, but these channels failed; phone the clinician",
  critTitle: "Critical results",
  critical: "Critical result",
  date: "Date",
  done: "Done.",
  enabled: "Enabled",
  examsCount: "examinations",
  existingShares: "Existing links",
  expires: "expires",
  exportCsv: "Export CSV",
  findings: "Findings",
  from: "From",
  hours: "Link valid for (hours, 1 to 168)",
  impression: "Impression",
  invoice: "Invoice",
  invoiceNo: "Invoice",
  kBilled: "Billed",
  kCritAck: "Critical acknowledgement",
  kCritOpen: "Open critical results",
  kExams: "Examinations",
  kNoShow: "No-show rate",
  kReview: "Waiting for peer review",
  kTat: "Median turnaround",
  kind: "Type",
  level: "Level",
  machHint: "Set the DICOM AE title of each machine. The Edge Gateway reads that machine's worklist for the day and reports progress back.",
  machTitle: "Machines and modality worklist",
  machine: "Machine",
  min: "min",
  modality: "Modality",
  move: "Move",
  moved: "Booking moved.",
  needSignin: "Sign in to see this page.",
  nextDay: "Next day",
  noAccess: "Your role does not include bookings.",
  noCharges: "No charges yet.",
  noCritical: "No critical results.",
  noMachines: "No machines are set up yet.",
  noShares: "No links yet.",
  noShow: "No-show",
  noTemplates: "No templates yet.",
  nothingToReview: "Nothing to review.",
  nothingWaiting: "Nothing waiting.",
  onbCode: "Code (2 to 6 capital letters or digits)",
  onbConn: "Kiorly marketplace",
  onbCreate: "Create centre",
  onbDone: "Centre created",
  onbHint: "Everything starts switched off. Switching the service on needs gate evidence from the founder.",
  onbId: "Organisation ID",
  onbMods: "Modalities",
  onbName: "Centre name",
  onbTitle: "Onboard a radiology centre (Kiorly administrators)",
  openExam: "Open examination",
  opens: "opens",
  outOfService: "out of service",
  ovAttention: "Needs attention",
  ovTitle: "Overview",
  overview: "Overview",
  patient: "Patient",
  patientProof: "Patient proof",
  payCash: "Record cash payment",
  peerQueue: "Peer review queue",
  polImages: "Let patients open their images in the app",
  polNotify: "Notify the patient when a report is released",
  polPay: "Hold release until paid",
  polPeer: "Require peer review before signing",
  polTitle: "Release policy",
  prevDay: "Previous day",
  print: "Print or save as PDF",
  qcFail: "Quality check failed",
  qcPass: "Quality check passed",
  radTitle: "Reporting worklist",
  raiseCritical: "Critical result",
  readyToReport: "Ready to report",
  refId: "Referral ID",
  refRef: "Reference",
  repeat: "Order a repeat",
  reportEditor: "Report",
  reportLang: "Report language",
  returnDraft: "Return to author",
  revoke: "Withdraw",
  revoked: "withdrawn",
  role_RADIOGRAPHER: "Technician",
  role_RADIOLOGIST: "Radiologist",
  role_RECEPTIONIST: "Reception",
  role_SCREENING_CLINICIAN: "Screening clinician",
  saveTemplate: "Save template",
  saved: "Saved.",
  sealedDoc: "Sealed document",
  send: "Send",
  service: "Service",
  share: "Share",
  shareHint: "Sharing needs a recorded consent. The link opens the sealed report only, expires, and can be withdrawn at any time.",
  shareLink: "Link",
  shareOnce: "Copy this link now. It is shown only once.",
  signinHint: "Sign in with your Kiorly Passport. On a development server, paste the access token you were given.",
  skip: "Skip to content",
  start: "Start",
  startExam: "Start examination",
  idChecked: "ID checked", idCheckedDone: "Identity confirmed", idHoldNote: "Identity did not match: resolve at reception before going on.",
  screening: "Safety screening", screenDecision: "Clinician decision", saveScreening: "Save screening", screeningDone: "Screening recorded", placeOnMachine: "Place on booked machine",
  ans_UNKNOWN: "Unknown", ans_NO: "No", ans_YES: "Yes", dec_CLEARED: "Cleared", dec_CLEARED_WITH_CONDITIONS: "Cleared with conditions", dec_NOT_CLEARED: "Not cleared",
  q_pregnancy: "Could the patient be pregnant?", q_contrast_allergy: "Previous reaction to contrast?", q_renal_function: "Known kidney problem?", q_implant_mri_safety: "Implant, device or metal in the body?",
  startReport: "Start report",
  stateCol: "Status",
  submitReview: "Send for peer review",
  svc: "Service",
  technique: "Technique",
  templateApplied: "Template applied. Review it before signing.",
  to: "To",
  tplAdminHint: "Templates belong to your centre, are versioned and exist in English and Arabic. They are starting points: the radiologist always edits and signs.",
  tplName: "Name",
  tplNameAr: "Arabic name",
  tplNew: "New template",
  tplSaved: "Centre template",
  tplTitle: "Report templates",
  unacknowledged: "Waiting for acknowledgement",
  version: "Version",
  viewImages: "Open images",
  viewerNote: "The image viewer is for review and comparison. Primary diagnosis follows your centre's cleared diagnostic workstation unless your regulator has cleared this viewer.",
  void: "Void",
  st_REQUESTED: "Requested",
  st_CONFIRMED: "Confirmed",
  st_CHECKED_IN: "Checked in",
  st_COMPLETED: "Completed",
  st_NO_SHOW: "No-show",
  st_CANCELLED: "Cancelled",
  st_RESCHEDULED: "Rescheduled",
  st_REJECTED: "Rejected",
  st_AWAITING_SCREENING: "Awaiting screening",
  st_SCREENING_HOLD: "Screening hold",
  st_IDENTITY_HOLD: "Identity hold",
  st_SCREENED: "Screened",
  st_SCHEDULED_ON_EQUIPMENT: "On the machine schedule",
  st_RESCHEDULE_REQUIRED: "Needs a new time",
  st_IN_PROGRESS: "In progress",
  st_ACQUIRED: "Acquired",
  st_INCOMPLETE: "Incomplete",
  st_TRANSFER_FAILED: "Transfer failed",
  st_STUDY_HOLD: "Study on hold",
  st_IMAGES_RECEIVED: "Images received",
  st_QC_PASSED: "Quality passed",
  st_QC_FAILED: "Quality failed",
  st_REPEAT_REQUIRED: "Repeat required",
  st_DRAFT: "Draft",
  st_IN_REVIEW: "In review",
  st_SIGNED: "Signed",
  st_RELEASED: "Released",
  st_SUPERSEDED: "Superseded",
  st_CAPTURED: "To invoice",
  st_INVOICED: "Invoiced",
  st_VOIDED: "Voided",
  e_PEER_REVIEW_REQUIRED: "An approving review by another radiologist is required before signing.",
  e_SELF_REVIEW_FORBIDDEN: "You cannot review your own report.",
  e_INVALID_TEMPLATE: "The template is not valid.",
  e_TEMPLATE_MODALITY_MISMATCH: "That template is for another modality.",
  e_INVALID_EXPIRY: "Choose 1 to 168 hours.",
  e_NO_CHARGES: "Nothing to invoice for this booking.",
  e_AE_TITLE_REQUIRED: "Set the machine's DICOM AE title first.",
  e_INVALID_AE_TITLE: "AE title: 1 to 16 letters, digits, underscore, dot or hyphen.",
  e_INVALID_ONBOARDING: "Choose at least one modality from the list.",
  e_SEAL_BROKEN: "The report no longer matches its seal. Contact support.",
  e_SIGNED_IMMUTABLE: "A signed report cannot be edited. Create an amendment or addendum.",
  e_NOT_ASSIGNED_RADIOLOGIST: "Only the assigned radiologist can do this.",
  e_INVALID_TRANSITION: "That step is not possible in the current state.",
  e_SLOT_UNAVAILABLE: "That time or machine is not available.",
  e_NOT_FOUND: "Not found.",
  e_DEPARTMENT_FORBIDDEN: "You are not assigned to this department.",
  e_CANNOT_RELEASE: "The report cannot be released yet.",
  e_CANNOT_START: "The examination cannot start yet: check identity, screening, referral and machine.",
  e_DUPLICATE: "This already exists.",
  e_REFERRAL_NOT_VALID: "A valid referral is required for this examination.",
  e_VERSION_CONFLICT: "Someone else changed this. Refresh and try again.",
  e_EMPTY_REPORT: "Findings and impression are required.",
  e_CREDENTIAL_NOT_VERIFIED: "Your professional credential is not verified.",
  e_LICENCE_EXPIRED: "Your licence has expired.",
  e_FALLBACK_CHANNEL_REQUIRED: "Add SMS or a phone call: an app notification alone is not enough.",
  e_RESPONSIBLE_CLINICIAN_REQUIRED: "Name the responsible clinician.",
  e_ESCALATION_CHAIN_REQUIRED: "An escalation step is required.",
  e_NOT_AUTHORISED_TO_ACKNOWLEDGE: "Only the responsible clinician or an escalation recipient can acknowledge.",
  e_QC_NOT_PASSED: "Quality control must pass first.",
  e_PDF_FONT_REQUIRED: "Use the printable document for Arabic reports.",
  e_AI_REVIEW_REQUIRED: "Confirm that you reviewed the AI-assisted content first.",
  e_RATE_LIMITED: "Too many attempts. Wait a moment.",
});
Object.assign(T.ar, {
  acknowledge: "تأكيد الاستلام",
  acknowledged: "تم تأكيد الاستلام",
  acqDone: "اكتمل التصوير",
  acqIncomplete: "غير مكتمل",
  actions: "إجراءات",
  active: "مفعّل",
  inactive: "غير مفعّل",
  addendum: "ملحق",
  amendment: "تعديل",
  advanced: "إعدادات متقدمة",
  aeTitle: "اسم AE للجهاز",
  allClear: "لا شيء يحتاج إلى انتباه.",
  amend: "تعديل أو إضافة ملحق",
  amount: "المبلغ",
  approve: "موافقة",
  aud_PATIENT: "المريض",
  aud_REFERRER: "الطبيب المحوِّل",
  aud_THIRD_PARTY: "جهة أخرى",
  audience: "لمن",
  b_LEGAL_REQUIREMENT: "مطلب قانوني",
  b_PATIENT_REQUEST: "بطلب من المريض",
  b_REFERRING_CLINICIAN_OF_RECORD: "الطبيب المحوِّل المسجّل",
  basis: "أساس الموافقة",
  billTitle: "الرسوم والفواتير",
  billing: "الفواتير",
  bkHint: "اسحب الحجز إلى وقت أو جهاز آخر، أو اخترْه واستخدم «نقل». يفحص الخادم كل شيء.",
  bkNew: "حجز جديد",
  bkTitle: "الحجوزات",
  bookingsCount: "حجز",
  cancel: "إلغاء",
  chCall: "مكالمة هاتفية",
  chPush: "إشعار التطبيق",
  chSms: "رسالة نصية",
  checkIn: "تسجيل الحضور",
  close: "إغلاق",
  comment: "تعليق",
  confirm: "تأكيد",
  consentBy: "من أعطى الموافقة",
  createLink: "إنشاء رابط",
  critChannels: "القنوات (يلزم بديل هاتفي أو رسالة نصية)",
  critDesc: "ما تم العثور عليه",
  critEscalate: "التصعيد إلى (معرّف المستخدم)",
  critHint: "تبقى كل نتيجة حرجة هنا حتى يؤكد أحد استلامها. تُصعَّد النتائج غير المؤكدة تلقائيًا، وبعد الخطوة الأخيرة يجب أن يتصل شخص بالهاتف.",
  critMinutes: "التأكيد خلال (دقائق)",
  critPhone: "اتصل الآن",
  critResponsible: "الطبيب المسؤول (معرّف المستخدم)",
  critSent: "تم إرسال النتيجة الحرجة.",
  critSentPartly: "تم الإرسال، لكن هذه القنوات فشلت؛ اتصل بالطبيب",
  critTitle: "النتائج الحرجة",
  critical: "نتيجة حرجة",
  date: "التاريخ",
  done: "تم.",
  enabled: "مفعّل",
  examsCount: "فحص",
  existingShares: "الروابط الحالية",
  expires: "تنتهي",
  exportCsv: "تصدير CSV",
  findings: "النتائج",
  from: "من",
  hours: "صلاحية الرابط (بالساعات، من 1 إلى 168)",
  impression: "الانطباع",
  invoice: "إصدار فاتورة",
  invoiceNo: "فاتورة",
  kBilled: "المفوتر",
  kCritAck: "زمن تأكيد النتائج الحرجة",
  kCritOpen: "نتائج حرجة مفتوحة",
  kExams: "الفحوصات",
  kNoShow: "نسبة عدم الحضور",
  kReview: "بانتظار المراجعة",
  kTat: "متوسط زمن التقرير",
  kind: "النوع",
  level: "المستوى",
  machHint: "حدّد اسم AE لكل جهاز. تقرأ البوابة الطرفية قائمة عمل الجهاز لليوم وتُبلغ بالتقدم.",
  machTitle: "الأجهزة وقائمة عمل الجهاز",
  machine: "الجهاز",
  min: "دقيقة",
  modality: "نوع الفحص",
  move: "نقل",
  moved: "تم نقل الحجز.",
  needSignin: "سجّل الدخول لعرض هذه الصفحة.",
  nextDay: "اليوم التالي",
  noAccess: "دورك لا يتضمن الحجوزات.",
  noCharges: "لا توجد رسوم بعد.",
  noCritical: "لا توجد نتائج حرجة.",
  noMachines: "لم يتم إعداد أجهزة بعد.",
  noShares: "لا توجد روابط بعد.",
  noShow: "لم يحضر",
  noTemplates: "لا توجد قوالب بعد.",
  nothingToReview: "لا شيء للمراجعة.",
  nothingWaiting: "لا شيء بالانتظار.",
  onbCode: "الرمز (من 2 إلى 6 أحرف كبيرة أو أرقام)",
  onbConn: "سوق كيورلي",
  onbCreate: "إنشاء المركز",
  onbDone: "تم إنشاء المركز",
  onbHint: "يبدأ كل شيء متوقفًا. تفعيل الخدمة يتطلب دليل اجتياز البوابة من المؤسس.",
  onbId: "معرّف المؤسسة",
  onbMods: "أنواع الفحوص",
  onbName: "اسم المركز",
  onbTitle: "إضافة مركز أشعة (لمديري كيورلي)",
  openExam: "فتح الفحص",
  opens: "مرات فتح",
  outOfService: "خارج الخدمة",
  ovAttention: "يحتاج إلى انتباه",
  ovTitle: "نظرة عامة",
  overview: "نظرة عامة",
  patient: "المريض",
  patientProof: "إثبات هوية المريض",
  payCash: "تسجيل دفع نقدي",
  peerQueue: "قائمة المراجعة",
  polImages: "السماح للمرضى بفتح صورهم في التطبيق",
  polNotify: "إشعار المريض عند اعتماد التقرير",
  polPay: "تأجيل الاعتماد حتى السداد",
  polPeer: "اشتراط المراجعة قبل التوقيع",
  polTitle: "سياسة الاعتماد",
  prevDay: "اليوم السابق",
  print: "طباعة أو حفظ PDF",
  qcFail: "فشل فحص الجودة",
  qcPass: "نجح فحص الجودة",
  radTitle: "قائمة التقارير",
  raiseCritical: "نتيجة حرجة",
  readyToReport: "جاهز للتقرير",
  refId: "رقم الإحالة",
  refRef: "المرجع",
  repeat: "طلب إعادة",
  reportEditor: "التقرير",
  reportLang: "لغة التقرير",
  returnDraft: "إعادة إلى الكاتب",
  revoke: "سحب",
  revoked: "مسحوب",
  role_RADIOGRAPHER: "فني أشعة",
  role_RADIOLOGIST: "أخصائي أشعة",
  role_RECEPTIONIST: "الاستقبال",
  role_SCREENING_CLINICIAN: "طبيب الفحص المسبق",
  saveTemplate: "حفظ القالب",
  saved: "تم الحفظ.",
  sealedDoc: "المستند المختوم",
  send: "إرسال",
  service: "الخدمة",
  share: "مشاركة",
  shareHint: "تتطلب المشاركة موافقة مسجّلة. يفتح الرابط التقرير المختوم فقط، وينتهي، ويمكن سحبه في أي وقت.",
  shareLink: "الرابط",
  shareOnce: "انسخ هذا الرابط الآن. يظهر مرة واحدة فقط.",
  signinHint: "سجّل الدخول بجواز كيورلي. على خادم التطوير، الصق رمز الدخول الذي حصلت عليه.",
  skip: "تخطَّ إلى المحتوى",
  start: "البدء",
  startExam: "بدء الفحص",
  idChecked: "تم التحقق من الهوية", idCheckedDone: "تم تأكيد الهوية", idHoldNote: "الهوية غير مطابقة: يجب حلها في الاستقبال قبل المتابعة.",
  screening: "فحص السلامة", screenDecision: "قرار الطبيب", saveScreening: "حفظ فحص السلامة", screeningDone: "تم تسجيل فحص السلامة", placeOnMachine: "الوضع على الجهاز المحجوز",
  ans_UNKNOWN: "غير معروف", ans_NO: "لا", ans_YES: "نعم", dec_CLEARED: "مسموح", dec_CLEARED_WITH_CONDITIONS: "مسموح بشروط", dec_NOT_CLEARED: "غير مسموح",
  q_pregnancy: "هل يحتمل أن تكون المريضة حاملًا؟", q_contrast_allergy: "هل حدث تفاعل سابق مع الصبغة؟", q_renal_function: "هل توجد مشكلة معروفة في الكلى؟", q_implant_mri_safety: "هل يوجد زرع أو جهاز أو معدن في الجسم؟",
  startReport: "بدء التقرير",
  stateCol: "الحالة",
  submitReview: "إرسال للمراجعة",
  svc: "الخدمة",
  technique: "التقنية",
  templateApplied: "تم تطبيق القالب. راجعه قبل التوقيع.",
  to: "إلى",
  tplAdminHint: "القوالب خاصة بمركزك ولها إصدارات وتتوفر بالعربية والإنجليزية. هي نقطة بداية: يحررها أخصائي الأشعة ويوقعها دائمًا.",
  tplName: "الاسم",
  tplNameAr: "الاسم بالعربية",
  tplNew: "قالب جديد",
  tplSaved: "قالب المركز",
  tplTitle: "قوالب التقارير",
  unacknowledged: "بانتظار التأكيد",
  version: "النسخة",
  viewImages: "فتح الصور",
  viewerNote: "عارض الصور للمراجعة والمقارنة. يتم التشخيص الأساسي على محطة التشخيص المعتمدة لدى مركزك ما لم تعتمد الجهة التنظيمية هذا العارض.",
  void: "إبطال",
  st_REQUESTED: "مطلوب",
  st_CONFIRMED: "مؤكد",
  st_CHECKED_IN: "حضر",
  st_COMPLETED: "مكتمل",
  st_NO_SHOW: "لم يحضر",
  st_CANCELLED: "ملغى",
  st_RESCHEDULED: "أُعيد جدولته",
  st_REJECTED: "مرفوض",
  st_AWAITING_SCREENING: "بانتظار الفحص المسبق",
  st_SCREENING_HOLD: "إيقاف للفحص المسبق",
  st_IDENTITY_HOLD: "إيقاف للتحقق من الهوية",
  st_SCREENED: "تم الفحص المسبق",
  st_SCHEDULED_ON_EQUIPMENT: "مجدول على الجهاز",
  st_RESCHEDULE_REQUIRED: "يحتاج موعدًا جديدًا",
  st_IN_PROGRESS: "جارٍ",
  st_ACQUIRED: "تم التصوير",
  st_INCOMPLETE: "غير مكتمل",
  st_TRANSFER_FAILED: "فشل النقل",
  st_STUDY_HOLD: "الدراسة معلقة",
  st_IMAGES_RECEIVED: "وصلت الصور",
  st_QC_PASSED: "اجتاز الجودة",
  st_QC_FAILED: "لم يجتز الجودة",
  st_REPEAT_REQUIRED: "يلزم تكرار",
  st_DRAFT: "مسودة",
  st_IN_REVIEW: "قيد المراجعة",
  st_SIGNED: "موقَّع",
  st_RELEASED: "معتمد",
  st_SUPERSEDED: "مستبدَل",
  st_CAPTURED: "بانتظار الفاتورة",
  st_INVOICED: "مفوتر",
  st_VOIDED: "مبطل",
  e_PEER_REVIEW_REQUIRED: "يلزم موافقة أخصائي أشعة آخر قبل التوقيع.",
  e_SELF_REVIEW_FORBIDDEN: "لا يمكنك مراجعة تقريرك بنفسك.",
  e_INVALID_TEMPLATE: "القالب غير صالح.",
  e_TEMPLATE_MODALITY_MISMATCH: "هذا القالب لنوع فحص آخر.",
  e_INVALID_EXPIRY: "اختر من 1 إلى 168 ساعة.",
  e_NO_CHARGES: "لا توجد رسوم لفوترتها لهذا الحجز.",
  e_AE_TITLE_REQUIRED: "حدّد اسم AE للجهاز أولًا.",
  e_INVALID_AE_TITLE: "اسم AE: من 1 إلى 16 حرفًا أو رقمًا أو _ . -",
  e_INVALID_ONBOARDING: "اختر نوع فحص واحدًا على الأقل.",
  e_SEAL_BROKEN: "التقرير لم يعد مطابقًا لختمه. تواصل مع الدعم.",
  e_SIGNED_IMMUTABLE: "لا يمكن تعديل تقرير موقَّع. أنشئ تعديلًا أو ملحقًا.",
  e_NOT_ASSIGNED_RADIOLOGIST: "هذا الإجراء لأخصائي الأشعة المكلّف فقط.",
  e_INVALID_TRANSITION: "هذه الخطوة غير ممكنة في الحالة الحالية.",
  e_SLOT_UNAVAILABLE: "هذا الوقت أو الجهاز غير متاح.",
  e_NOT_FOUND: "غير موجود.",
  e_DEPARTMENT_FORBIDDEN: "أنت غير مُسنَد إلى هذا القسم.",
  e_CANNOT_RELEASE: "لا يمكن اعتماد التقرير بعد.",
  e_CANNOT_START: "لا يمكن بدء الفحص بعد: راجع الهوية والفحص المسبق والإحالة والجهاز.",
  e_DUPLICATE: "هذا موجود بالفعل.",
  e_REFERRAL_NOT_VALID: "يلزم وجود إحالة صالحة لهذا الفحص.",
  e_VERSION_CONFLICT: "غيّر شخص آخر هذا. حدّث وحاول مجددًا.",
  e_EMPTY_REPORT: "النتائج والانطباع مطلوبان.",
  e_CREDENTIAL_NOT_VERIFIED: "شهادتك المهنية غير موثّقة.",
  e_LICENCE_EXPIRED: "انتهت صلاحية ترخيصك.",
  e_FALLBACK_CHANNEL_REQUIRED: "أضف رسالة نصية أو مكالمة: الإشعار وحده لا يكفي.",
  e_RESPONSIBLE_CLINICIAN_REQUIRED: "حدّد الطبيب المسؤول.",
  e_ESCALATION_CHAIN_REQUIRED: "يلزم تحديد خطوة تصعيد.",
  e_NOT_AUTHORISED_TO_ACKNOWLEDGE: "التأكيد للطبيب المسؤول أو لمن وصله التصعيد فقط.",
  e_QC_NOT_PASSED: "يجب اجتياز فحص الجودة أولًا.",
  e_PDF_FONT_REQUIRED: "استخدم المستند القابل للطباعة للتقارير العربية.",
  e_AI_REVIEW_REQUIRED: "أكّد أنك راجعت المحتوى المدعوم بالذكاء الاصطناعي أولًا.",
  e_RATE_LIMITED: "محاولات كثيرة. انتظر قليلًا.",
});
Object.assign(T.en, {
  e_ALREADY_CLAIMED: "This referral is already claimed.",
  e_BOOKING_NOT_CONFIRMED: "The booking is not confirmed yet.",
  e_DATE_INVALID: "Enter a valid date.",
  e_EQUIPMENT_NOT_BOOKED: "The booking holds a different machine.",
  e_INTEGRITY_FAILED: "The file is damaged. Send it again.",
  e_MARKETPLACE_CLOSED: "Online booking is closed for this service.",
  e_MODALITY_MISMATCH: "The machine does not do this type of examination.",
  e_NOT_EDITABLE: "This can no longer be edited.",
  e_NOT_SIGNED: "Only a signed report can be revised.",
  e_REFERRAL_NOT_CLAIMED: "Claim the referral first.",
  e_REFERRAL_REQUIRED: "This examination needs a referral.",
  e_REFERRER_NOT_VERIFIED: "The referring clinician is not verified.",
  e_REFUND_EXCEEDS_PAID: "The refund is more than was paid.", rrSent: "Refund asked. A different person must approve it.", rrTitle: "Refunds waiting for approval", rrApproved: "Approved: make the refund from the booking", rrWaiting: "Waiting for another person", rrApprove: "Approve", plBriefing: "Business briefing", plCadence: "Period", pl_daily: "Yesterday", pl_weekly: "Last seven days", plNotSent: "Preview only. Nothing is sent.", plProfit: "Profitability", plBy: "Group by", plby_examination: "Examination", plby_branch: "Branch", plby_payer: "Payer", plConsumables: "consumables", plReading: "reading fees", plEquipment: "equipment", plContribution: "left after these", plReadingRate: "Reading fee per examination", plEquipmentRate: "Equipment cost per examination", plDowntimeRate: "Downtime cost per hour", plSaveRates: "Save rates", plWhatIf: "What if (an estimate; nothing changes)", plType: "Change", plPrice: "New average price", plCapacityDelta: "Change in capacity (units)", plCostDelta: "Change in cost", plCapacity: "Current capacity (units), if known", plFixed: "Fixed cost for the period, if known", plNoShow: "No-show %, if known", plMonths: "Months ahead", pls_LAST_YEAR: "Follows the same months last year.", pls_NOT_ENOUGH_HISTORY: "No seasonal shape: fewer than twelve complete months.", plBacktest: "Past check, average error:", plNoBacktest: "Not enough history to check past accuracy.", plRun: "Estimate", plMargin: "Margin", plMissing: "Not enough data. Missing", plt_PRICE: "New price", plt_STAFFING: "Staff", plt_HOURS: "Working hours", plt_EQUIPMENT: "Equipment", wq_toSubmit: "To submit", wq_awaitingPayer: "Waiting for the payer", wq_approvalsPending: "Approvals waiting", wq_appealsOpen: "Appeals open", ap_OPEN: "Open", ap_UPHELD: "Payer kept its answer", ap_OVERTURNED: "Payer changed its answer", ap_WITHDRAWN: "Withdrawn", apReason: "Why the answer is disputed", apFile: "File an appeal", wq_denied: "Denied", wq_settlementExceptions: "Short paid", wq_overdue: "Unpaid for over 30 days", e_REFUND_NEEDS_APPROVAL: "A different person must approve this refund first.", e_SECOND_PERSON_REQUIRED: "The person who asked cannot approve.",
  e_SIGNER_ROLE: "Only a radiologist can do this.",
  e_STUDY_ASSOCIATION_MISMATCH: "These images belong to a different examination.",
  e_STUDY_ASSOCIATED_WITH_OTHER_EXAM: "These images are already linked to another examination.",
  e_TERMINAL_STATE: "This is already finished.",
  e_UPLOAD_SIZE: "The file is too large.",
  e_UPLOAD_TYPE_REJECTED: "This file type is not accepted.",
  e_WRONG_MACHINE: "This is the wrong machine for the booking.",
  e_AUTOMATED_SIGNING_FORBIDDEN: "Reports are signed only by a person.",
  e_PATIENT_PROOF_REQUIRED: "Ask the patient for proof of identity.",
  e_PATIENT_MISMATCH: "The patient does not match.",
  e_EXAM_PATIENT_MISMATCH: "The examination belongs to another patient.",
  e_PHYSICIAN_REQUIRED: "A radiologist or screening clinician must decide this screening.", e_NOT_A_CLINICIAN: "Screening is decided by a credentialed clinician.",
  e_NOT_FULFILLABLE: "This referral cannot be used any more.",
  e_ITEM_ALREADY_FULFILLED: "This item was already done.",
  e_ALREADY_EXPIRED: "This has expired.",
});
Object.assign(T.ar, {
  e_ALREADY_CLAIMED: "هذه الإحالة مستخدمة بالفعل.",
  e_BOOKING_NOT_CONFIRMED: "الحجز غير مؤكد بعد.",
  e_DATE_INVALID: "أدخل تاريخًا صحيحًا.",
  e_EQUIPMENT_NOT_BOOKED: "الحجز على جهاز آخر.",
  e_INTEGRITY_FAILED: "الملف تالف. أعد إرساله.",
  e_MARKETPLACE_CLOSED: "الحجز عبر الإنترنت مغلق لهذه الخدمة.",
  e_MODALITY_MISMATCH: "هذا الجهاز لا يجري هذا النوع من الفحوص.",
  e_NOT_EDITABLE: "لا يمكن تعديل هذا بعد الآن.",
  e_NOT_SIGNED: "لا يمكن مراجعة إلا التقرير الموقَّع.",
  e_REFERRAL_NOT_CLAIMED: "استخدم الإحالة أولًا.",
  e_REFERRAL_REQUIRED: "هذا الفحص يتطلب إحالة.",
  e_REFERRER_NOT_VERIFIED: "الطبيب المحوِّل غير موثّق.",
  e_REFUND_EXCEEDS_PAID: "المبلغ المسترد أكبر من المدفوع.", rrSent: "تم طلب الاسترداد. يجب أن يوافق شخص آخر.", rrTitle: "استردادات تنتظر الموافقة", rrApproved: "تمت الموافقة: نفّذ الاسترداد من الحجز", rrWaiting: "في انتظار شخص آخر", rrApprove: "موافقة", plBriefing: "ملخص الأعمال", plCadence: "الفترة", pl_daily: "أمس", pl_weekly: "آخر سبعة أيام", plNotSent: "معاينة فقط. لا يتم إرسال شيء.", plProfit: "الربحية", plBy: "التجميع حسب", plby_examination: "الفحص", plby_branch: "الفرع", plby_payer: "جهة الدفع", plConsumables: "المستهلكات", plReading: "أتعاب القراءة", plEquipment: "الأجهزة", plContribution: "المتبقي بعدها", plReadingRate: "أتعاب القراءة لكل فحص", plEquipmentRate: "تكلفة الجهاز لكل فحص", plDowntimeRate: "تكلفة ساعة التوقف", plSaveRates: "حفظ المعدلات", plWhatIf: "ماذا لو (تقدير، دون أي تغيير)", plType: "التغيير", plPrice: "متوسط السعر الجديد", plCapacityDelta: "التغير في السعة (وحدات)", plCostDelta: "التغير في التكلفة", plCapacity: "السعة الحالية (وحدات) إن وُجدت", plFixed: "التكلفة الثابتة للفترة إن وُجدت", plNoShow: "نسبة عدم الحضور % إن وُجدت", plMonths: "عدد الأشهر القادمة", pls_LAST_YEAR: "يتبع نمط الأشهر نفسها من العام الماضي.", pls_NOT_ENOUGH_HISTORY: "لا يوجد نمط موسمي: أقل من اثني عشر شهراً كاملاً.", plBacktest: "التحقق من الماضي، متوسط الخطأ:", plNoBacktest: "لا يوجد سجل كافٍ للتحقق من الدقة.", plRun: "قدّر", plMargin: "الهامش", plMissing: "البيانات غير كافية. ينقص", plt_PRICE: "سعر جديد", plt_STAFFING: "الموظفون", plt_HOURS: "ساعات العمل", plt_EQUIPMENT: "المعدات", wq_toSubmit: "بانتظار الإرسال", wq_awaitingPayer: "بانتظار رد جهة التأمين", wq_approvalsPending: "موافقات معلقة", wq_appealsOpen: "تظلمات مفتوحة", ap_OPEN: "مفتوح", ap_UPHELD: "أبقت جهة التأمين قرارها", ap_OVERTURNED: "غيرت جهة التأمين قرارها", ap_WITHDRAWN: "مسحوب", apReason: "سبب الاعتراض على القرار", apFile: "تقديم تظلم", wq_denied: "مرفوضة", wq_settlementExceptions: "سُددت جزئياً", wq_overdue: "غير مسددة منذ أكثر من 30 يوماً", e_REFUND_NEEDS_APPROVAL: "يجب أن يوافق شخص آخر على هذا الاسترداد أولًا.", e_SECOND_PERSON_REQUIRED: "لا يمكن لمن طلب الاسترداد أن يوافق عليه.",
  e_SIGNER_ROLE: "هذا الإجراء لأخصائي الأشعة فقط.",
  e_STUDY_ASSOCIATION_MISMATCH: "هذه الصور تخص فحصًا آخر.",
  e_STUDY_ASSOCIATED_WITH_OTHER_EXAM: "هذه الصور مرتبطة بفحص آخر.",
  e_TERMINAL_STATE: "هذا العنصر منتهٍ بالفعل.",
  e_UPLOAD_SIZE: "الملف كبير جدًا.",
  e_UPLOAD_TYPE_REJECTED: "نوع الملف غير مقبول.",
  e_WRONG_MACHINE: "هذا الجهاز لا يطابق الحجز.",
  e_AUTOMATED_SIGNING_FORBIDDEN: "التقارير يوقّعها شخص فقط.",
  e_PATIENT_PROOF_REQUIRED: "اطلب من المريض إثبات هويته.",
  e_PATIENT_MISMATCH: "المريض غير مطابق.",
  e_EXAM_PATIENT_MISMATCH: "الفحص يخص مريضًا آخر.",
  e_PHYSICIAN_REQUIRED: "يجب أن يقرر أخصائي الأشعة أو طبيب الفحص في فحص السلامة هذا.", e_NOT_A_CLINICIAN: "يقرر فحص السلامة طبيب معتمد.",
  e_NOT_FULFILLABLE: "لا يمكن استخدام هذه الإحالة بعد الآن.",
  e_ITEM_ALREADY_FULFILLED: "تم تنفيذ هذا البند بالفعل.",
  e_ALREADY_EXPIRED: "انتهت صلاحية هذا.",
});
Object.assign(T.en, {
  brandProduct: "Radiology", byKiorly: "by Kiorly", theme: "Theme", themeDark: "Switch to dark theme", themeLight: "Switch to light theme", menu: "Menu",
  loginTitle: "Sign in to Kiorly Radiology", loginLead: "Bookings, worklists, reporting and billing for your imaging centre, in one place.",
  loginPassport: "Sign in with Kiorly Passport", loginPassportNote: "Passport sign-in is switched on when the Passport client is registered for this environment. Until then it is unavailable.",
  loginTest: "Test sign-in", loginDevOnly: "Development sign-in: shown only on test environments, never in production.", loginOrg: "Imaging centre", loginRole: "Role", loginSignIn: "Sign in (test)",
  loginToken: "Use an access token", roleRadiologist: "Radiologist", roleTechnician: "Technician", roleReception: "Reception", roleAdmin: "Administrator", loginFailed: "Sign-in failed. Try again.",
  loginPassportOff: "Kiorly Passport is not connected on this environment yet.", loginPassportReady: "Use the Kiorly Passport account linked to your mobile number.", loginWorking: "Signing you in…",
  loginChoose: "You work at more than one imaging centre. Choose one to continue.", loginAgain: "Try again",
  ppNOT_STAFF: "This Kiorly Passport is not invited to any imaging centre. Ask your centre administrator to invite your mobile number.", ppCANCELLED: "Sign-in was cancelled.",
  ppSTATE_MISMATCH: "The sign-in link expired or was opened in another tab. Please try again.", ppPASSPORT_ERROR: "Kiorly Passport could not complete the sign-in. Please try again.",
  ppPASSPORT_UNAVAILABLE: "Kiorly Passport cannot be reached right now. Please try again shortly.", ppPASSPORT_NOT_CONFIGURED: "Kiorly Passport is not connected on this environment yet.",
  staffTitle: "Staff", staffInvite: "Invite staff member", staffHow: "Staff sign in with Kiorly Passport. Invite a mobile number and role here; access ends as soon as you remove it (an open session ends within one hour).",
  staffPhone: "Mobile number", staffName: "Name", staffInviteHint: "Enter the mobile number the person uses for Kiorly Passport. They sign in with Passport and are linked the first time.",
  staffActive: "Signed in", staffPending: "Invited", staffRevoke: "Remove access", staffRevokeConfirm: "Remove this person's access to the centre?", staffNone: "No staff invited yet.", staffInvited: "Invitation saved. Ask the person to sign in with Kiorly Passport.", staffRevoked: "Access removed", cancel: "Cancel",
});
Object.assign(T.ar, {
  brandProduct: "للأشعة", byKiorly: "من كيورلي", theme: "المظهر", themeDark: "التبديل إلى المظهر الداكن", themeLight: "التبديل إلى المظهر الفاتح", menu: "القائمة",
  loginTitle: "تسجيل الدخول إلى كيورلي للأشعة", loginLead: "الحجوزات وقوائم العمل والتقارير والفواتير لمركز الأشعة في مكان واحد.",
  loginPassport: "الدخول عبر كيورلي باسبورت", loginPassportNote: "يُفعَّل الدخول عبر الباسبورت عند تسجيل تطبيق الباسبورت لهذه البيئة. حتى ذلك الحين لا يتوفر.",
  loginTest: "دخول تجريبي", loginDevOnly: "دخول للتطوير: يظهر في بيئات الاختبار فقط، ولا يظهر في الإنتاج أبدًا.", loginOrg: "مركز الأشعة", loginRole: "الدور", loginSignIn: "دخول (تجريبي)",
  loginToken: "استخدام رمز دخول", roleRadiologist: "أخصائي أشعة", roleTechnician: "فني أشعة", roleReception: "الاستقبال", roleAdmin: "المسؤول", loginFailed: "تعذّر تسجيل الدخول. حاول مرة أخرى.",
  loginPassportOff: "لم يتم ربط كيورلي باسبورت في هذه البيئة بعد.", loginPassportReady: "استخدم حساب كيورلي باسبورت المرتبط برقم هاتفك المحمول.", loginWorking: "جارٍ تسجيل دخولك…",
  loginChoose: "أنت تعمل في أكثر من مركز أشعة. اختر واحدًا للمتابعة.", loginAgain: "حاول مرة أخرى",
  ppNOT_STAFF: "حساب كيورلي باسبورت هذا غير مدعو إلى أي مركز أشعة. اطلب من مسؤول المركز دعوة رقم هاتفك.", ppCANCELLED: "تم إلغاء تسجيل الدخول.",
  ppSTATE_MISMATCH: "انتهت صلاحية رابط الدخول أو فُتح في تبويب آخر. حاول مرة أخرى.", ppPASSPORT_ERROR: "تعذّر على كيورلي باسبورت إتمام الدخول. حاول مرة أخرى.",
  ppPASSPORT_UNAVAILABLE: "تعذّر الوصول إلى كيورلي باسبورت الآن. حاول بعد قليل.", ppPASSPORT_NOT_CONFIGURED: "لم يتم ربط كيورلي باسبورت في هذه البيئة بعد.",
  staffTitle: "الفريق", staffInvite: "دعوة عضو في الفريق", staffHow: "يسجّل الفريق الدخول عبر كيورلي باسبورت. ادعُ رقم الهاتف والدور هنا؛ ينتهي الوصول فور إزالته (وتنتهي الجلسة المفتوحة خلال ساعة).",
  staffPhone: "رقم الهاتف المحمول", staffName: "الاسم", staffInviteHint: "أدخل رقم الهاتف المحمول الذي يستخدمه الشخص في كيورلي باسبورت. يسجّل الدخول عبر باسبورت ويُربط في أول مرة.",
  staffActive: "سجّل الدخول", staffPending: "مدعو", staffRevoke: "إزالة الوصول", staffRevokeConfirm: "إزالة وصول هذا الشخص إلى المركز؟", staffNone: "لم تتم دعوة أحد بعد.", staffInvited: "تم حفظ الدعوة. اطلب من الشخص تسجيل الدخول عبر كيورلي باسبورت.", staffRevoked: "تمت إزالة الوصول", cancel: "إلغاء",
});
let lang = "en", token = "";
try { const l = localStorage.getItem("rm_lang"); if (l === "ar" || l === "en") lang = l; } catch { /* storage may be blocked */ }
// French and Spanish: catalogues load on demand and only while the server reports the rollout flag ON (both OFF by default). Held keys (clinical, consent, financial) stay in the approved source.
const loadExtra = async (id) => {
  if (id === "ar" || id === "en" || T[id]) return;
  const m = await import(`./i18n/catalog-${id}.js`);
  T[id] = buildCatalogue(id, T, m[id.toUpperCase()], m[`HELD_${id.toUpperCase()}`]);
};
try { token = sessionStorage.getItem("rm_token") ?? ""; } catch { /* storage may be blocked */ }
const $ = (s, r = document) => r.querySelector(s);
const out = $("#out");
const show = (v) => { out.textContent = typeof v === "string" ? v : JSON.stringify(v, null, 2); };

function applyLang() {
  document.documentElement.lang = lang; document.documentElement.dir = dirOf(lang);
  for (const el of document.querySelectorAll("[data-i]")) { const t = T[lang][el.dataset.i]; if (t) el.textContent = t; }
  for (const el of document.querySelectorAll("[data-ia]")) { const t = T[lang][el.dataset.ia]; if (t) el.setAttribute("aria-label", t); }
  for (const m of langMenus) m.render();

  syncTheme();
  document.dispatchEvent(new CustomEvent("kx-lang"));
}
async function api(method, path, body, headers = {}) {
  const res = await fetch(path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message ?? data.error ?? res.status), { data });
  return data;
}
const note = (msg, bad) => { const t = $("#toast"); t.textContent = msg; t.className = bad ? "toast bad" : "toast"; t.hidden = false; clearTimeout(note.h); note.h = setTimeout(() => { t.hidden = true; }, 5000); };
const run = async (fn) => { try { show(await fn()); note(T[lang].done ?? "Done"); } catch (e) { show(`${T[lang].error}: ${e.data?.error ?? ""} ${e.message}`); note(errText(e), true); } };
if (new URLSearchParams(location.search).get("debug") === "1") $("#techlog").hidden = false;
const iso = (v) => new Date(v).toISOString();

// Switching language re-labels the open screen in place: the token, the selected patient, study, form fields and drafts are not touched, and nothing is sent to the server.
const switchTo = async (id) => { const v = choose(id); if (!v || v === lang) return; await loadExtra(v); lang = v; applyLang(); };
const langMenus = [$("#lang"), $("#loginlang")].map((b) => mountLanguageMenu(b, { current: () => lang, onChoose: (id) => void switchTo(id), label: () => langLabel(lang), announce: true }));
// Theme: light by default; dark only when the person chose it (theme.js applied the saved choice before the first paint)
function syncTheme() { const dark = document.documentElement.dataset.theme === "dark"; const b = $("#themebtn"); b.setAttribute("aria-pressed", String(dark)); b.setAttribute("aria-label", T[lang][dark ? "themeLight" : "themeDark"]); }
const toggleTheme = () => { const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = next; try { localStorage.setItem("rm_theme", next); } catch { /* optional */ } syncTheme(); };
$("#themebtn").addEventListener("click", toggleTheme); $("#logintheme").addEventListener("click", toggleTheme);
// Phone: the side navigation is a drawer
const nav = $("#sidenav"), menuBtn = $("#menubtn");
menuBtn.addEventListener("click", () => { const o = nav.classList.toggle("open"); menuBtn.setAttribute("aria-expanded", String(o)); });
// Sign-in page until there is a session; the app after
let authCfg = { passport: { enabled: false }, devLogin: false };
const sessionUi = () => { $("#login").hidden = !!token; $("#app").hidden = !token; $("#signout").hidden = !token; if (!token) void loadLogin(); else void applyFeatures(); };
const keepToken = (t) => { token = t; try { sessionStorage.setItem("rm_token", token); } catch { /* optional */ } };
async function loadLogin() { // what this environment offers: Kiorly Passport, and the test sign-in on test environments only
  try { const r = await fetch("/v1/auth/config"); if (r.ok) authCfg = await r.json(); } catch { /* API unreachable: Passport shows as unavailable */ }
  const on = !!authCfg.passport?.enabled; $("#ppbtn").disabled = !on; $("#ppnote").dataset.i = on ? "loginPassportReady" : "loginPassportOff"; $("#ppnote").textContent = T[lang][$("#ppnote").dataset.i];
  // Arrived from Kiorly Home (?sso=passport&from=kiorly-home): start Passport at once; the Passport session is already open, so the person lands signed in
  if (on && new URLSearchParams(location.search).get("sso") === "passport") { history.replaceState(null, "", location.pathname + location.hash); try { await window.kiorlyPassport.start(authCfg.passport, { lang }); return; } catch { /* stays on the sign-in page with the button */ } }
  $("#authbox").hidden = !authCfg.devLogin;
  if (!authCfg.devLogin) return;
  try { const r = await fetch("/v1/auth/dev-orgs"); if (!r.ok) return; const { orgs } = await r.json(); if (!orgs?.length) return;
    $("#devorg").replaceChildren(...orgs.map((o) => Object.assign(document.createElement("option"), { value: o.slug, textContent: o.name }))); $("#devlogin").hidden = false; } catch { /* no test sign-in here */ }
}
$("#ppbtn").addEventListener("click", async () => { $("#ppbtn").disabled = true; try { await window.kiorlyPassport.start(authCfg.passport, { lang }); } catch { $("#ppbtn").disabled = false; note(T[lang].ppPASSPORT_UNAVAILABLE, true); } });
const ppText = (code) => T[lang][`pp${code}`] ?? T[lang].ppPASSPORT_ERROR;
/** Return from Kiorly Passport: the API exchanges the code and verifies the ID token; several centres: choose one with the signed ticket. */
async function finishPassport(ret) {
  $("#login").hidden = false; $("#app").hidden = true;
  const card = $("#login .login-card"); for (const n of card.querySelectorAll(":scope > :not(.brand):not(h1)")) n.hidden = true;
  const box = document.createElement("div"); box.className = "stack"; box.setAttribute("role", "status"); box.textContent = T[lang].loginWorking; card.append(box);
  const fail = (code) => { const p = Object.assign(document.createElement("p"), { className: "banner bad", textContent: ppText(code) }); p.setAttribute("role", "alert");
    const again = Object.assign(document.createElement("button"), { type: "button", className: "btn primary block", textContent: T[lang].loginAgain }); again.addEventListener("click", () => location.reload()); box.replaceChildren(p, again); };
  if (ret.error) return fail(ret.error);
  const done = (r) => { keepToken(r.token); location.reload(); };
  try { done(await api("POST", "/v1/auth/passport", ret.exchange)); }
  catch (e) {
    if (e.data?.error !== "ORG_CHOICE_REQUIRED" || !e.data.orgs) return fail(e.data?.error ?? "PASSPORT_ERROR");
    const lead = Object.assign(document.createElement("p"), { className: "lead", textContent: T[lang].loginChoose });
    box.replaceChildren(lead, ...e.data.orgs.map((o) => { const b = Object.assign(document.createElement("button"), { type: "button", className: "btn secondary block", textContent: o.name });
      b.addEventListener("click", async () => { try { done(await api("POST", "/v1/auth/passport", { ticket: e.data.ticket, orgId: o.id })); } catch (er) { fail(er.data?.error ?? "PASSPORT_ERROR"); } }); return b; }));
  }
}
$("#devgo").addEventListener("click", async () => {
  try { const r = await api("POST", "/v1/auth/dev-login", { orgSlug: $("#devorg").value, role: $("#devrole").value }); keepToken(r.token); sessionUi(); void ris?.refresh.overview(); }
  catch { note(T[lang].loginFailed, true); }
});
// Staff (centre administrators): invite by mobile number and role, list, remove access
async function loadStaff() {
  const list = $("#stafflist"); let rows = [];
  try { rows = (await api("GET", "/v1/staff")).staff; } catch (e) { list.textContent = errText(e); return; }
  if (!rows.length) { list.replaceChildren(Object.assign(document.createElement("p"), { className: "hint", textContent: T[lang].staffNone })); return; }
  list.replaceChildren(...rows.map((s) => {
    const row = document.createElement("div"); row.className = "item cand";
    const who = document.createElement("strong"); who.textContent = s.displayName ?? "—";
    const ph = Object.assign(document.createElement("span"), { className: "mono", textContent: s.phone ?? "" }); ph.dir = "ltr";
    const role = Object.assign(document.createElement("span"), { textContent: T[lang][`role${s.role[0].toUpperCase()}${s.role.slice(1)}`] ?? s.role });
    const st = Object.assign(document.createElement("span"), { className: `badge ${s.status === "ACTIVE" ? "ok" : "warn"}`, textContent: s.status === "ACTIVE" ? T[lang].staffActive : T[lang].staffPending });
    const rm = Object.assign(document.createElement("button"), { type: "button", className: "btn ghost sm go", textContent: T[lang].staffRevoke });
    rm.addEventListener("click", async () => { if (!confirm(T[lang].staffRevokeConfirm)) return; try { await api("POST", `/v1/staff/${encodeURIComponent(s.id)}/revoke`, {}); note(T[lang].staffRevoked); void loadStaff(); } catch (e) { note(errText(e), true); } });
    row.append(who, ph, role, st, rm); return row;
  }));
}
$("#staffadd").addEventListener("click", () => { $("#staffform").hidden = false; $("#staffform [name=phone]").focus(); });
$("#staffcancel").addEventListener("click", () => { $("#staffform").hidden = true; });
$("#staffform").addEventListener("submit", async (ev) => { ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
  try { await api("POST", "/v1/staff", { phone: f.phone, role: f.role, ...(f.displayName ? { displayName: f.displayName } : {}) }); ev.target.reset(); ev.target.hidden = true; note(T[lang].staffInvited); void loadStaff(); } catch (e) { note(errText(e), true); } });
$("#signout").addEventListener("click", () => { token = ""; try { sessionStorage.removeItem("rm_token"); } catch {} location.hash = ""; location.reload(); });
$("#save").addEventListener("click", () => { token = $("#token").value.trim(); try { sessionStorage.setItem("rm_token", token); } catch {} $("#token").value = ""; $("#who").textContent = token ? T[lang].ready : ""; sessionUi(); void ris?.refresh.overview(); });
// set further down (connect screen, guided tour); declared here because the restored tab can be clicked before they exist
let connect = null, tour = null;
Object.assign(T.en, {
  sfTitle: "Shared business view", sfUnavailable: "Not available", sfNature_ACTUAL: "Actual", sfNature_ESTIMATED: "Estimate", sfStatus_INSUFFICIENT_DATA: "Not enough data", sfStatus_UNSUPPORTED: "Not recorded", sfComplete: "Complete", sfChange: "Change from the previous period", sfHow: "How this is worked out", sfMoneyLost: "Money lost", sfWaste: "Waste", sfAttention: "Needs attention", sfCauses: "Possible causes", sfSuggested: "Suggested actions", sfNoneFound: "Nothing found by the rules that ran.", sfActions: "Actions", sfNoActions: "No actions yet.", sfNotChecked: "Not checked", sfState_DETECTED: "Detected", sfState_INVESTIGATING: "Investigating", sfState_ANALYZED: "Analysed", sfState_RECOMMENDED: "Recommended", sfState_APPROVED: "Approved", sfState_ASSIGNED: "Assigned", sfState_EXECUTING: "In progress", sfState_EXECUTED: "Done", sfState_MEASURED: "Measured", sfState_VERIFIED: "Verified", sfState_DISMISSED: "Dismissed", sfState_COMPENSATED: "Reversed", fiTitle: "Financial intelligence", fiHint: "Each figure shows how it is worked out and where it comes from. A figure with a missing input is unknown, not zero.", fiUnknown: "Unknown", fiKnownPart: "Known part only", fiSource: "Source", fiNewest: "Newest record", fiCoverage: "Rows with a value", fiDetails: "Show the rows", fiNoRows: "No rows in this period.", fiKind_ACTUAL: "Actual", fiKind_ESTIMATED: "Estimate", fiKind_UNKNOWN: "Unknown", fi_revenue_booked: "Booked revenue", fiHow_revenue_booked: "Charges minus voided charges.", fi_cash_collected: "Cash collected", fiHow_cash_collected: "Payments received minus refunds.", fi_receivables_patient: "Patients owe", fiHow_receivables_patient: "Self-pay charges not yet paid.", fi_receivables_insurance: "Insurers owe", fiHow_receivables_insurance: "Open claims, agreed or claimed amount, minus payments.", fi_cost_consumables: "Consumables used", fiHow_cost_consumables: "Quantity used at the current unit cost.", fi_margin_after_consumables: "Revenue after consumables", fiHow_margin_after_consumables: "Not profit: staff, equipment and overhead are not recorded.", fi_equipment_utilisation: "Machine utilisation", fiHow_equipment_utilisation: "Booked time out of configured opening time.", ccCustomize: "Customize", ccUp: "Move up", ccDown: "Move down", ccAlways: "Always shown", ccShow: "Show", ccHide: "Hide", ccRestore: "Restore default", cc_studiesOnHold: "Studies on hold", cc_identityOrSafetyHold: "Identity or safety holds", cc_transferFailed: "Image transfers failed", cc_criticalUnacknowledged: "Critical results not acknowledged", cc_equipmentOutOfService: "Machines out of service", cc_referralsToBook: "Referrals waiting to be booked", cc_examsToday: "Examinations booked today", cc_awaitingScreening: "Waiting for safety screening", cc_awaitingReport: "Waiting for a signed report", cc_archiveTestFailed: "Image archive test failed"
});
Object.assign(T.ar, {
  sfTitle: "عرض الأعمال المشترك", sfUnavailable: "غير متاح", sfNature_ACTUAL: "فعلي", sfNature_ESTIMATED: "تقديري", sfStatus_INSUFFICIENT_DATA: "بيانات غير كافية", sfStatus_UNSUPPORTED: "غير مسجل", sfComplete: "الاكتمال", sfChange: "التغير عن الفترة السابقة", sfHow: "طريقة الحساب", sfMoneyLost: "أموال ضائعة", sfWaste: "الهدر", sfAttention: "يحتاج إلى متابعة", sfCauses: "أسباب محتملة", sfSuggested: "إجراءات مقترحة", sfNoneFound: "لم تجد القواعد التي عملت شيئًا.", sfActions: "الإجراءات", sfNoActions: "لا توجد إجراءات بعد.", sfNotChecked: "لم يتم فحصه", sfState_DETECTED: "تم الاكتشاف", sfState_INVESTIGATING: "قيد التحقيق", sfState_ANALYZED: "تم التحليل", sfState_RECOMMENDED: "تمت التوصية", sfState_APPROVED: "معتمد", sfState_ASSIGNED: "مُسند", sfState_EXECUTING: "قيد التنفيذ", sfState_EXECUTED: "منفذ", sfState_MEASURED: "تم القياس", sfState_VERIFIED: "تم التحقق", sfState_DISMISSED: "مستبعد", sfState_COMPENSATED: "تم عكسه", fiTitle: "الذكاء المالي", fiHint: "يوضح كل رقم طريقة حسابه ومصدره. الرقم الذي ينقصه مُدخل يظهر «غير معروف» وليس صفرًا.", fiUnknown: "غير معروف", fiKnownPart: "الجزء المعروف فقط", fiSource: "المصدر", fiNewest: "أحدث سجل", fiCoverage: "الصفوف التي لها قيمة", fiDetails: "عرض التفاصيل", fiNoRows: "لا توجد صفوف في هذه الفترة.", fiKind_ACTUAL: "فعلي", fiKind_ESTIMATED: "تقديري", fiKind_UNKNOWN: "غير معروف", fi_revenue_booked: "الإيراد المسجل", fiHow_revenue_booked: "الرسوم ناقص الرسوم الملغاة.", fi_cash_collected: "المبالغ المحصلة", fiHow_cash_collected: "المدفوعات المستلمة ناقص المبالغ المردودة.", fi_receivables_patient: "المستحق على المرضى", fiHow_receivables_patient: "رسوم الدفع الذاتي غير المسددة.", fi_receivables_insurance: "المستحق على شركات التأمين", fiHow_receivables_insurance: "المطالبات المفتوحة، بالمبلغ المعتمد أو المطالَب به، ناقص المدفوع.", fi_cost_consumables: "المستهلكات المستخدمة", fiHow_cost_consumables: "الكمية المستخدمة بتكلفة الوحدة الحالية.", fi_margin_after_consumables: "الإيراد بعد المستهلكات", fiHow_margin_after_consumables: "ليس ربحًا: تكلفة العاملين والأجهزة والمصروفات العامة غير مسجلة.", fi_equipment_utilisation: "استغلال الأجهزة", fiHow_equipment_utilisation: "وقت الحجز من وقت العمل المحدد.", ccCustomize: "تخصيص", ccUp: "تحريك لأعلى", ccDown: "تحريك لأسفل", ccAlways: "ظاهر دائمًا", ccShow: "إظهار", ccHide: "إخفاء", ccRestore: "استعادة الافتراضي", cc_studiesOnHold: "دراسات معلّقة", cc_identityOrSafetyHold: "تعليق للهوية أو السلامة", cc_transferFailed: "فشل نقل الصور", cc_criticalUnacknowledged: "نتائج حرجة لم يُقر باستلامها", cc_equipmentOutOfService: "أجهزة خارج الخدمة", cc_referralsToBook: "إحالات تنتظر الحجز", cc_examsToday: "فحوص محجوزة اليوم", cc_awaitingScreening: "في انتظار فحص السلامة", cc_awaitingReport: "في انتظار تقرير موقّع", cc_archiveTestFailed: "فشل اختبار أرشيف الصور"
});
// Guides (KFB): the workspace code and the guide bundle load on first open, so the initial page weight is unchanged
let helpMod = null;
const helpModule = () => (helpMod ??= import("./help.js").then((m) => m.initHelp({ tr, getLang: () => lang, can: (x) => ris?.can?.(x) ?? false, ensureMe: () => ris?.loadMe?.(), el, openTab: (t) => document.querySelector(`[role=tab][data-tab="${t}"]`)?.click() })));
for (const tab of document.querySelectorAll("[data-tab]")) tab.addEventListener("click", () => {
  nav.classList.remove("open"); menuBtn.setAttribute("aria-expanded", "false");
  for (const t of document.querySelectorAll("[data-tab]")) { t.setAttribute("aria-selected", String(t === tab)); $("#" + t.dataset.tab).hidden = t !== tab; }
  void ris?.refresh[tab.dataset.tab]?.();
  if (tab.dataset.tab === "overview") { void quality.loadAnalytics(); if (token) void tour?.firstRun(); }
  if (tab.dataset.tab === "ops") void ops.loadAll();
  if (tab.dataset.tab === "integrations") void connect?.load();
  if (tab.dataset.tab === "help") void helpModule().then((h) => h.refresh());
  if (tab.dataset.tab === "admin") { void loadStaff(); void quality.loadCredentials(); void quality.loadFollowups(); void loadSubscription(); }
});
const forms = {
  booking: (f) => api("POST", "/v1/bookings", { serviceId: f.serviceId, patientKey: f.patientKey, equipmentId: f.equipmentId, start: iso(f.start), end: iso(f.end), ...(f.referralId ? { referralId: f.referralId } : {}) }, { "idempotency-key": crypto.randomUUID() }),
  claim: (f) => api("POST", "/v1/referrals/claim", { reference: f.reference, patientProof: f.proof }),
  config: (f) => api("PUT", `/v1/config/${encodeURIComponent(f.key)}`, { value: JSON.parse(f.value), reason: f.reason }),
  switch: (f) => api("PUT", `/v1/marketplace/${f.level}/${encodeURIComponent(f.id)}`, { enabled: f.enabled === "on", reason: f.reason }),
};
for (const form of document.querySelectorAll("form[data-act]")) form.addEventListener("submit", (e) => { e.preventDefault(); run(() => forms[form.dataset.act](Object.fromEntries(new FormData(form)))); });

// ---- Patients: look up, register, Kiorly Passport scan (the API decides everything; this only presents it) ----

// Wave 2 world-class screens (credentials, follow-ups, coded assessment, priors, contrast safety)
Object.assign(T.en, {
  loading: "Loading…",
  saTitle: "Coded assessment (optional)",
  saScheme: "Scheme",
  saNone: "None",
  saCategory: "Category",
  saSide: "Side",
  saSideNA: "Not applicable",
  saLeft: "Left",
  saRight: "Right",
  saBoth: "Both sides",
  saHint: "The code is sealed with the report. Follow-up is created only from your centre's own approved rules.",
  priorsTitle: "Prior studies",
  priorsNone: "No earlier studies of this patient at this centre.",
  priorsAge: "{d} days ago",
  priorsNoReport: "No signed report.",
  rel_SAME_PROCEDURE: "Same examination",
  rel_SAME_MODALITY: "Same modality",
  rel_SAME_BODY_PART: "Same body part",
  rel_OTHER: "Other",
  priorsOutside: "Outside study",
  priorsArchive: "In the archive",
  priorsArchiveDown: "The image archive did not answer; its older studies are not listed.",
  credTitle: "Staff credentials",
  credHow: "Report signing and screening-rule approval follow this register, not the sign-in. One person enters a licence or registration; another checks it with the issuer and verifies it.",
  credStaff: "Staff reference",
  credKind: "Credential",
  credIssuer: "Issuer",
  credNumber: "Number",
  credIssued: "Issued on",
  credExpires: "Expires on",
  credAdd: "Add credential",
  credNone: "No credentials recorded yet.",
  ck_PROFESSIONAL_LICENCE: "Professional licence",
  ck_SYNDICATE_REGISTRATION: "Syndicate registration",
  ck_SPECIALTY_CERTIFICATE: "Specialty certificate",
  ck_RADIATION_SAFETY: "Radiation safety",
  ck_CPR_BLS: "CPR / BLS",
  ck_OTHER: "Other",
  cs_UNVERIFIED: "Not verified",
  cs_VERIFIED: "Verified",
  cs_EXPIRED: "Expired",
  cs_SUSPENDED: "Suspended",
  cs_REVOKED: "Revoked",
  credVerify: "Verify",
  credSuspend: "Suspend",
  credRevoke: "Revoke",
  al_NOTICE: "expires soon",
  al_WARNING: "expires very soon",
  al_EXPIRED: "expired",
  fuTitle: "Follow-ups due",
  fuHint: "Created from coded assessments where your centre has an approved follow-up rule.",
  fuNone: "No open follow-ups.",
  fuDue: "Due",
  fa_ROUTINE_SCREENING: "Routine screening",
  fa_SHORT_INTERVAL_FOLLOW_UP: "Short-interval follow-up",
  fa_ADDITIONAL_IMAGING: "Additional imaging",
  fa_TISSUE_SAMPLING_RECOMMENDED: "Tissue sampling recommended",
  fa_MULTIDISCIPLINARY_REVIEW: "Multidisciplinary review",
  fa_NONE: "None",
  fo_BOOKED: "Booked",
  fo_DONE: "Done",
  fo_DECLINED: "Declined",
  fo_NOT_NEEDED: "Not needed",
  ctTitle: "Contrast safety",
  ctPlanned: "Contrast is planned",
  ctEgfr: "eGFR (mL/min/1.73 m²)",
  ctEgfrDate: "eGFR measured on",
  ctAllergy: "Contrast allergy",
  ctPrior: "Previous contrast reaction",
  ctHint: "The system never clears contrast: it can only stop the examination for the radiologist's decision.",
  ctStop: "Contrast stopped for the radiologist",
  ctNoStop: "No contrast stop found. The clinician still decides.",
  cts_THRESHOLDS_NOT_APPROVED: "the centre's eGFR thresholds are not approved",
  cts_EGFR_MISSING: "no eGFR",
  cts_EGFR_OUTDATED: "eGFR result too old",
  cts_EGFR_BELOW_STOP: "eGFR below the stop level",
  cts_EGFR_BELOW_REVIEW: "eGFR below the review level",
  cts_CONTRAST_ALLERGY: "known allergy",
  cts_ALLERGY_UNKNOWN: "allergy not known",
  cts_PRIOR_REACTION: "previous reaction",
  e_CONTRAST_RADIOLOGIST_REQUIRED: "Contrast is stopped for this patient. Only a radiologist can clear it.",
  e_FOUR_EYES_REQUIRED: "A different administrator must verify a credential you entered.",
  e_STRUCTURED_MODALITY_MISMATCH: "This coding scheme is not used for this modality.",
  e_CREDENTIAL_NOT_VERIFIABLE: "This credential cannot be verified (expired, or it is your own).",
});
Object.assign(T.ar, {
  loading: "جارٍ التحميل…",
  saTitle: "تصنيف مُرمَّز (اختياري)",
  saScheme: "النظام",
  saNone: "بدون",
  saCategory: "الفئة",
  saSide: "الجهة",
  saSideNA: "لا ينطبق",
  saLeft: "يسار",
  saRight: "يمين",
  saBoth: "الجهتان",
  saHint: "يُختَم الرمز مع التقرير. لا تُنشأ متابعة إلا من قواعد مركزك المعتمدة.",
  priorsTitle: "الفحوص السابقة",
  priorsNone: "لا توجد فحوص سابقة لهذا المريض في هذا المركز.",
  priorsAge: "قبل {d} يومًا",
  priorsNoReport: "لا يوجد تقرير موقَّع.",
  rel_SAME_PROCEDURE: "الفحص نفسه",
  rel_SAME_MODALITY: "الجهاز نفسه",
  rel_SAME_BODY_PART: "المنطقة نفسها",
  rel_OTHER: "أخرى",
  priorsOutside: "فحص من مركز آخر",
  priorsArchive: "في الأرشيف",
  priorsArchiveDown: "لم يستجب أرشيف الصور؛ لم تُعرض فحوصه الأقدم.",
  credTitle: "اعتمادات الطاقم",
  credHow: "توقيع التقارير واعتماد قواعد الفحص المسبق يتبعان هذا السجل وليس تسجيل الدخول. يُدخل شخص الترخيص أو القيد، ويتحقق منه شخص آخر لدى الجهة المُصدِرة.",
  credStaff: "مرجع الموظف",
  credKind: "الاعتماد",
  credIssuer: "الجهة المُصدِرة",
  credNumber: "الرقم",
  credIssued: "تاريخ الإصدار",
  credExpires: "تاريخ الانتهاء",
  credAdd: "إضافة اعتماد",
  credNone: "لا توجد اعتمادات مسجَّلة بعد.",
  ck_PROFESSIONAL_LICENCE: "ترخيص مزاولة المهنة",
  ck_SYNDICATE_REGISTRATION: "قيد النقابة",
  ck_SPECIALTY_CERTIFICATE: "شهادة التخصص",
  ck_RADIATION_SAFETY: "الوقاية الإشعاعية",
  ck_CPR_BLS: "الإنعاش القلبي",
  ck_OTHER: "أخرى",
  cs_UNVERIFIED: "غير مُتحقَّق منه",
  cs_VERIFIED: "مُتحقَّق منه",
  cs_EXPIRED: "منتهٍ",
  cs_SUSPENDED: "موقوف",
  cs_REVOKED: "مُلغى",
  credVerify: "تحقّق",
  credSuspend: "إيقاف",
  credRevoke: "إلغاء",
  al_NOTICE: "ينتهي قريبًا",
  al_WARNING: "ينتهي قريبًا جدًا",
  al_EXPIRED: "منتهٍ",
  fuTitle: "متابعات مستحقة",
  fuHint: "تُنشأ من التصنيفات المُرمَّزة حين يكون لدى مركزك قاعدة متابعة معتمدة.",
  fuNone: "لا توجد متابعات مفتوحة.",
  fuDue: "تستحق في",
  fa_ROUTINE_SCREENING: "فحص دوري",
  fa_SHORT_INTERVAL_FOLLOW_UP: "متابعة بعد مدة قصيرة",
  fa_ADDITIONAL_IMAGING: "تصوير إضافي",
  fa_TISSUE_SAMPLING_RECOMMENDED: "يُوصى بأخذ عينة",
  fa_MULTIDISCIPLINARY_REVIEW: "مراجعة متعددة التخصصات",
  fa_NONE: "لا شيء",
  fo_BOOKED: "تم الحجز",
  fo_DONE: "تمّت",
  fo_DECLINED: "رفض المريض",
  fo_NOT_NEEDED: "غير لازمة",
  ctTitle: "سلامة الصبغة",
  ctPlanned: "الصبغة مخطَّط لها",
  ctEgfr: "معدل الترشيح (مل/دقيقة/1.73 م²)",
  ctEgfrDate: "تاريخ قياس معدل الترشيح",
  ctAllergy: "حساسية من الصبغة",
  ctPrior: "تفاعل سابق مع الصبغة",
  ctHint: "لا يُجيز النظام الصبغة أبدًا: يستطيع فقط إيقاف الفحص لقرار أخصائي الأشعة.",
  ctStop: "أُوقفت الصبغة لقرار أخصائي الأشعة",
  ctNoStop: "لا يوجد سبب لإيقاف الصبغة. القرار للطبيب.",
  cts_THRESHOLDS_NOT_APPROVED: "حدود معدل الترشيح للمركز غير معتمدة",
  cts_EGFR_MISSING: "لا يوجد معدل ترشيح",
  cts_EGFR_OUTDATED: "نتيجة معدل الترشيح قديمة",
  cts_EGFR_BELOW_STOP: "معدل الترشيح أقل من حد الإيقاف",
  cts_EGFR_BELOW_REVIEW: "معدل الترشيح أقل من حد المراجعة",
  cts_CONTRAST_ALLERGY: "حساسية معروفة",
  cts_ALLERGY_UNKNOWN: "الحساسية غير معروفة",
  cts_PRIOR_REACTION: "تفاعل سابق",
  e_CONTRAST_RADIOLOGIST_REQUIRED: "الصبغة موقوفة لهذا المريض. لا يجيزها إلا أخصائي الأشعة.",
  e_FOUR_EYES_REQUIRED: "يجب أن يتحقق مسؤول آخر من الاعتماد الذي أدخلته.",
  e_STRUCTURED_MODALITY_MISMATCH: "نظام الترميز هذا لا يُستخدم لهذا الجهاز.",
  e_CREDENTIAL_NOT_VERIFIABLE: "لا يمكن التحقق من هذا الاعتماد (منتهٍ أو خاص بك).",
});
Object.assign(T.en, {
  anTitle: "Management analytics",
  anBy: "Group by",
  anByBranch: "Branch",
  anByMachine: "Machine",
  anByRadiologist: "Radiologist",
  anByDay: "Day",
  anRun: "Show",
  anCsv: "Download CSV",
  anHint: "Each figure shows what it counts and out of what. Without a denominator it shows no data, not zero.",
  anKpi: "Measure",
  anGroup: "Group",
  anValue: "Value",
  anOf: "Count / out of",
  anNoData: "No data",
  anNoCapacity: "Utilisation needs your centre's opening minutes per machine and day (Advanced configuration: capacity).",
  tatTitle: "Report turnaround",
  anPriority: "Priority",
  anSigned: "Signed",
  anMedian: "Median minutes",
  anTarget: "Target minutes",
  anOver: "Over target",
  anLate: "{n} open examinations are past their turnaround target.",
  anNoTargets: "Set your centre's turnaround targets to compare (Advanced configuration: tat_targets).",
  kpi_utilisation: "Utilisation %",
  kpi_no_show_rate: "No-show rate %",
  kpi_cancellation_rate: "Cancellation rate %",
  kpi_revenue_per_provider: "Charges per radiologist",
  kpi_collection_rate: "Collection rate %",
  kpi_average_wait: "Average wait (minutes)",
  pri_STAT: "STAT",
  pri_URGENT: "Urgent",
  pri_ROUTINE: "Routine",
});
Object.assign(T.ar, {
  anTitle: "تحليلات الإدارة",
  anBy: "التجميع حسب",
  anByBranch: "الفرع",
  anByMachine: "الجهاز",
  anByRadiologist: "أخصائي الأشعة",
  anByDay: "اليوم",
  anRun: "عرض",
  anCsv: "تنزيل CSV",
  anHint: "يوضح كل رقم ما يعدّه ومن أي إجمالي. إن لم يوجد إجمالي يظهر «لا بيانات» وليس صفرًا.",
  anKpi: "المقياس",
  anGroup: "المجموعة",
  anValue: "القيمة",
  anOf: "العدد / من إجمالي",
  anNoData: "لا بيانات",
  anNoCapacity: "يحتاج معدل الاستخدام إلى دقائق عمل مركزك لكل جهاز في اليوم (الإعدادات المتقدمة: capacity).",
  tatTitle: "زمن إنجاز التقارير",
  anPriority: "الأولوية",
  anSigned: "موقَّعة",
  anMedian: "الوسيط بالدقائق",
  anTarget: "الهدف بالدقائق",
  anOver: "تجاوزت الهدف",
  anLate: "{n} فحوص مفتوحة تجاوزت هدف زمن الإنجاز.",
  anNoTargets: "حدِّد أهداف زمن الإنجاز لمركزك للمقارنة (الإعدادات المتقدمة: tat_targets).",
  kpi_utilisation: "معدل الاستخدام %",
  kpi_no_show_rate: "نسبة عدم الحضور %",
  kpi_cancellation_rate: "نسبة الإلغاء %",
  kpi_revenue_per_provider: "الرسوم لكل أخصائي",
  kpi_collection_rate: "نسبة التحصيل %",
  kpi_average_wait: "متوسط الانتظار (دقائق)",
  pri_STAT: "فوري",
  pri_URGENT: "عاجل",
  pri_ROUTINE: "اعتيادي",
});
const tr = (k) => T[lang][k] ?? k;
const errText = (e) => T[lang]["e_" + (e.data?.error ?? "")] ?? `${T[lang].error}: ${e.data?.error ?? e.message}`;
const ptForm = $("#ptform"), ppForm = $("#ppform"), ptStatus = $("#ptstatus"), ppStatus = $("#ppstatus"), ppResult = $("#ppresult"), ptMatches = $("#ptmatches");
let passportRef = null, pollTimer = null, ris = null;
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

ptForm.elements.regMode.addEventListener("change", () => { for (const l of ptForm.querySelectorAll("[data-reg]")) l.hidden = l.dataset.reg !== ptForm.elements.regMode.value; });
ptForm.addEventListener("submit", async (e) => {
  e.preventDefault(); ptStatus.textContent = "";
  const v = ptValues(); const body = clean({ name: v.fullName, dob: v.dob, sex: v.sex, phone: v.phone, nationalId: v.nationalId });
  try { const r = await api("POST", "/v1/patients/identity/match", body); showMatches(ptMatches, r.candidates, "ptUse", usePatient); } catch (err) { ptStatus.textContent = errText(err); }
});
$("#ptregister").addEventListener("click", async () => {
  const v = ptValues(); ptStatus.textContent = "";
  if (!v.fullName || !v.dob || (!v.sex && !v.nationalId)) { ptStatus.textContent = tr("ptNeed"); return; }
  const registration = !v.regMode ? undefined : v.regMode === "F_INTERNATIONAL" ? { mode: v.regMode, travelDocument: { number: v.docNumber, issuingCountry: v.docCountry } } : { mode: v.regMode, representative: { name: v.guardianName, relationship: v.guardianRelation } };
  const draft = clean({ fullName: v.fullName, dob: v.dob, phone: v.phone, sex: v.sex, nationalId: v.nationalId, registration });
  try {
    const r = passportRef ? await api("POST", "/v1/patients/identity/passport/confirm", { action: "CREATE", kiorlyPatientRef: passportRef, draft }) : await api("POST", "/v1/patients", draft);
    passportRef = null; ptStatus.textContent = `${tr("ptRegistered")}: ${r.patientKey}`; show(r);
  } catch (err) {
    ptStatus.textContent = errText(err);
    if (err.data?.error !== "PATIENT_MATCH_CONFIRMATION_REQUIRED") return;
    // phone, name and date of birth alone do not prove it is the same person: staff choose and confirm; the server accepts only the record it suggested
    try {
      const m = await api("POST", "/v1/patients/identity/match", clean({ name: v.fullName, dob: v.dob, sex: v.sex, phone: v.phone, nationalId: v.nationalId }));
      showMatches(ptMatches, m.candidates, "ptSamePerson", async (c) => {
        if (!(await confirmAction(tr, { title: "ptSameTitle", body: "ptSameBody", confirmKey: "ptSamePerson", danger: false }))) return;
        try { const r = await api("POST", "/v1/patients", { ...draft, confirmPatientKey: c.patientKey }); ptStatus.textContent = `${tr("ptReused")}: ${r.patientKey}`; ptMatches.replaceChildren(); show(r); }
        catch (e2) { ptStatus.textContent = errText(e2); }
      });
    } catch (e1) { ptStatus.textContent = errText(e1); }
  }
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
    try { await api("POST", "/v1/patients/identity/passport/confirm", { action: "LINK", kiorlyPatientRef: g.kiorlyPatientRef, patientKey: c.patientKey }); ppStatus.textContent = tr("ppLinkedDone"); } catch (err) { ppStatus.textContent = errText(err); }
  }, g.linkedPatientKey);
  ppResult.append(ul);
  if (g.draft && !g.linkedPatientKey) {
    const b = el("button", tr("ppFill")); b.type = "button";
    b.addEventListener("click", () => { for (const [k, v] of [["fullName", g.draft.fullName], ["dob", g.draft.dob], ["phone", g.draft.phone], ["sex", g.draft.sex]]) if (v) ptForm.elements[k].value = v; passportRef = g.kiorlyPatientRef; ptStatus.textContent = tr("ptFilled"); ptForm.elements.fullName.focus(); });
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

// ===== GA (4 Dec 2026): self-serve sign-up, the centre's subscription, and sections hidden when their feature is off =====
Object.assign(T.en, {
  suOpen: "New imaging centre? Create your account", suCentre: "Centre name", suOwner: "Your name", suPhone: "Your mobile number (the one you use for Kiorly Passport)", suBranch: "Branch name (optional)",
  suModalities: "Examinations you offer", suXRAY: "X-ray", suUS: "Ultrasound", suCT: "CT scan", suMRI: "MRI", suMAMMO: "Mammography", suDEXA: "Bone density (DEXA)",
  suHint: "Your centre starts on the free Lite plan. You become its administrator when you sign in with Kiorly Passport using this mobile number.", suCreate: "Create my centre",
  suDone: "Your centre is ready. Sign in with Kiorly Passport using the mobile number you entered.", suPickOne: "Choose at least one examination.",
  subTitle: "Subscription", subPlan: "Plan", subStatus: "Status", subRenews: "Renews on", subEnds: "Ends on", subPayment: "Payment method", subNoPayment: "No payment method on file yet",
  subPriceTbc: "Price to be confirmed", subUpgrade: "Upgrade", subCurrent: "Current plan", subAutoOn: "Turn automatic renewal on", subAutoOff: "Turn automatic renewal off",
  subAutoOffTitle: "Turn automatic renewal off?", subAutoOffBody: "At the end of the period the centre moves to the free Lite plan. Your data is kept.", subAutoOffOk: "Turn off",
  subActivated: "Plan activated. The first charge is at the end of the period.", subNeedsPayment: "Add a payment method before the period ends.", perMONTHLY: "per month", perANNUAL: "per year",
  plan_LITE: "Lite (free)", plan_RADIOLOGY_PRO: "Radiology Pro", st_ACTIVE: "Active", st_PAST_DUE: "Payment overdue", st_SUSPENDED: "Suspended",
  tourHelp: "Getting started", tourChecklist: "Getting started", tourRole: "Show the guide for", tourProgress: "Progress", tourDone: "done", tourGo: "Open", tourStart: "Start the guided tour", tourHide: "Hide",
  tourBack: "Back", tourNext: "Next", tourFinish: "Finish", tourSkip: "Skip",
  tourRoleOwner: "Owner", tourRoleAdmin: "Administrator", tourRoleReception: "Reception", tourRoleTechnician: "Technician", tourRoleRadiologist: "Radiologist", tourRoleFinance: "Finance",
  tiStaff: "Invite your staff", tiStaffHint: "Each person signs in with Kiorly Passport using the mobile number you invite.", tiPacs: "Connect your PACS", tiPacsHint: "Images open from your own archive.",
  tiCatalogue: "Check your examinations and prices", tiCatalogueHint: "Your sign-up created one examination and one machine per modality; adjust them.", tiPlan: "Choose your plan", tiPlanHint: "You start on Lite; upgrade when you are ready.",
  tiConnect: "List your centre on Kiorly (optional)", tiConnectHint: "Patients find and book you on Kiorly once it is approved.", tiCredentials: "Record your radiologists' licences", tiCredentialsHint: "Only a verified, in-date licence can sign a report.",
  tiTemplates: "Review the report templates", tiTemplatesHint: "Built-in English and Arabic templates per modality.", tiMachines: "Set each machine's AE title", tiMachinesHint: "So the machine reads its worklist.",
  tiPatient: "Register a patient", tiPatientHint: "Search first: duplicates are caught.", tiBooking: "Book an examination", tiBookingHint: "Pick a free slot on the calendar.", tiSchedule: "Check today's schedule",
  tiWorklist: "Open your worklist", tiReporting: "Report your first examination", tiCritical: "Know how critical results work", tiCriticalHint: "They are escalated until someone acknowledges them.",
  tiBilling: "Review charges and invoices", tiClaims: "Follow insurance claims", tiKpis: "Read the management dashboard",
  tsOverview: "Today at a glance", tsOverviewBody: "Examinations, turnaround, billing and open critical results for the dates you choose.", tsStaff: "Invite staff", tsStaffBody: "Add a mobile number and a role. The person signs in with Kiorly Passport and is linked the first time.",
  tsPlan: "Your plan", tsPlanBody: "Your plan, renewal date and payment method. Upgrade here once a price is set.", tsPacs: "Your PACS", tsPacsBody: "Point Kiorly Radiology at your DICOMweb archive. Credentials are stored as secret references only.",
  tsConnect: "Kiorly marketplace", tsConnectBody: "Finish the steps and send the request. Kiorly reviews it before your centre appears.", tsCredentials: "Staff credentials", tsCredentialsBody: "One administrator enters a licence, a second one verifies it.",
  tsTemplates: "Report templates", tsTemplatesBody: "Choose a template per modality and language.", tsPatient: "Patients", tsPatientBody: "Search by name, phone or national ID before registering.",
  tsBooking: "New booking", tsBookingBody: "Choose the patient, the examination and a free slot.", tsCalendar: "The calendar", tsCalendarBody: "Every machine's day; free slots are open to click.",
  tsSchedule: "Day schedule", tsScheduleBody: "The day's list per machine.", tsWorklist: "Technician worklist", tsWorklistBody: "Examinations waiting to be acquired, in order.",
  tsReporting: "Reporting worklist", tsReportingBody: "Open an examination, write or choose a template, then sign.", tsCritical: "Critical results", tsCriticalBody: "Raised findings and their acknowledgement.",
  tsBilling: "Charges and invoices", tsBillingBody: "Filter by status; refunds need a reason.", tsClaims: "Insurance claims", tsClaimsBody: "Claims and their state with each payer.", tsKpis: "Dashboard", tsKpisBody: "Volumes, turnaround and no-shows, exportable.",
  doc_national_id: "Owner's national ID", doc_commercial_registration: "Commercial registration", doc_tax_registration_card: "Tax registration card", doc_facility_licence: "Facility licence", doc_radiation_safety: "Radiation safety certificate",
  doc_professional_licence: "Professional licence", doc_commercial_registry_entry: "Commercial registry entry", doc_moh_facility: "Ministry of Health facility record", doc_radiation: "Radiation licence", doc_ems_licence: "Medical services licence", doc_bank_proof: "Proof of bank account",
  cxTitle: "Kiorly marketplace (Kiorly Connect)", cxHint: "List your centre on Kiorly so patients can find and book it. Finish each step, then send the request; Kiorly reviews it before anything goes live.", cxProgress: "Progress",
  cxPayout: "Payout label (never a bank account number)", cxSave: "Save", cxTerms: "Accept the Kiorly marketplace terms", cxTermsDone: "Terms accepted.", cxEnrolment: "Enrolment code from Kiorly", cxEmail: "Contact e-mail (optional)",
  cxSend: "Send the request to Kiorly", cxSendTitle: "Send the request to Kiorly?", cxSendBody: "Kiorly receives your centre's catalogue, licences status and contact. A person at Kiorly reviews it; nothing goes live before that.", cxSent: "Request sent. Kiorly will review it.",
  cxCredsOnce: "These credentials are shown only once. Store them in your secret manager now; they cannot be shown again.", cxClientKey: "Client key", cxClientSecret: "Client secret", cxWebhookSecret: "Webhook secret",
  cxPolicy: "What Kiorly will ask for", cxPolicyHint: "Advice from the Kiorly provider policy for imaging centres in your market. It is guidance only: a person at Kiorly decides.", cxDocuments: "Documents", cxCredentials: "Credentials", cxRequired: "Required", cxOptional: "Optional",
  cxRisk: "Review level", cxDecision: "Kiorly always reviews by hand: nothing is approved automatically.", risk_LOW: "Standard", risk_MEDIUM: "Enhanced", risk_HIGH: "Full review",
  cxs_STANDALONE: "Not started", cxs_CONSENTED: "In progress", cxs_REQUESTED: "Waiting for Kiorly", cxs_CHANGES_REQUESTED: "Changes requested", cxs_REJECTED: "Not accepted", cxs_APPROVED: "Live on Kiorly", cxs_PAUSED: "Paused",
  cxt_done: "Done", cxt_action_needed: "To do", cxt_waiting_kiorly: "Waiting for Kiorly", cxt_blocked: "Not yet",
  cxk_facility: "Branch set up", cxk_catalogue: "Examinations listed", cxk_price_list: "Every examination priced", cxk_licence: "Facility and radiation licences recorded", cxk_payout: "Payout label", cxk_terms: "Marketplace terms", cxk_request: "Request sent", cxk_live: "Live on Kiorly",
  cxh_licence: "Record each branch's facility licence and radiation licence in Configuration.", cxh_price_list: "Set a price on every examination in your catalogue.",
  paneHead: "Your imaging centre, in one place", paneSub: "Bookings, worklists, reporting and billing, connected to your PACS and to Kiorly.",
  hl1: "Worklists and reporting", hl1d: "Technician and radiologist worklists, structured reports, sign-off.", hl2: "Bookings and reception", hl2d: "Online booking, queue and self check-in.",
  hl3: "Billing and insurance", hl3d: "Invoices, claims and reconciliation.", paneTrust: "Secure sign-in with Kiorly Passport", byKiorlyCaps: "By Kiorly", productName: "Kiorly Radiology",
  e_NO_ACTIVE_PRICE: "This plan has no price in your market yet. Kiorly will confirm it.", e_PLAN_REQUIRED: "Choose a paid plan.", e_ALREADY_PAID: "The centre is already on a paid plan.", e_PAN_NOT_ACCEPTED: "Card numbers are never entered here.",
});
Object.assign(T.ar, {
  suOpen: "مركز أشعة جديد؟ أنشئ حسابك", suCentre: "اسم المركز", suOwner: "اسمك", suPhone: "رقم هاتفك المحمول (المستخدم في كيورلي باسبورت)", suBranch: "اسم الفرع (اختياري)",
  suModalities: "الفحوصات التي تقدمها", suXRAY: "أشعة سينية", suUS: "موجات صوتية", suCT: "أشعة مقطعية", suMRI: "رنين مغناطيسي", suMAMMO: "أشعة الثدي", suDEXA: "قياس كثافة العظام",
  suHint: "يبدأ مركزك على باقة لايت المجانية. تصبح مديره عند تسجيل الدخول بكيورلي باسبورت بهذا الرقم.", suCreate: "أنشئ مركزي",
  suDone: "مركزك جاهز. سجّل الدخول بكيورلي باسبورت بالرقم الذي أدخلته.", suPickOne: "اختر فحصًا واحدًا على الأقل.",
  subTitle: "الاشتراك", subPlan: "الباقة", subStatus: "الحالة", subRenews: "يتجدد في", subEnds: "ينتهي في", subPayment: "وسيلة الدفع", subNoPayment: "لا توجد وسيلة دفع محفوظة بعد",
  subPriceTbc: "السعر يُحدد لاحقًا", subUpgrade: "ترقية", subCurrent: "الباقة الحالية", subAutoOn: "تشغيل التجديد التلقائي", subAutoOff: "إيقاف التجديد التلقائي",
  subAutoOffTitle: "إيقاف التجديد التلقائي؟", subAutoOffBody: "في نهاية المدة ينتقل المركز إلى باقة لايت المجانية. تبقى بياناتك محفوظة.", subAutoOffOk: "إيقاف",
  subActivated: "تم تفعيل الباقة. أول خصم في نهاية المدة.", subNeedsPayment: "أضف وسيلة دفع قبل نهاية المدة.", perMONTHLY: "شهريًا", perANNUAL: "سنويًا",
  plan_LITE: "لايت (مجانية)", plan_RADIOLOGY_PRO: "راديولوجي برو", st_ACTIVE: "نشط", st_PAST_DUE: "الدفع متأخر", st_SUSPENDED: "موقوف",
  tourHelp: "البداية", tourChecklist: "البداية", tourRole: "اعرض الدليل لـ", tourProgress: "التقدم", tourDone: "تم", tourGo: "فتح", tourStart: "ابدأ الجولة التعريفية", tourHide: "إخفاء",
  tourBack: "السابق", tourNext: "التالي", tourFinish: "إنهاء", tourSkip: "تخطي",
  tourRoleOwner: "المالك", tourRoleAdmin: "المدير", tourRoleReception: "الاستقبال", tourRoleTechnician: "الفني", tourRoleRadiologist: "أخصائي الأشعة", tourRoleFinance: "الحسابات",
  tiStaff: "ادعُ فريقك", tiStaffHint: "يسجّل كل شخص الدخول بكيورلي باسبورت برقم الهاتف الذي تدعوه به.", tiPacs: "اربط نظام PACS", tiPacsHint: "تُفتح الصور من أرشيفك الخاص.",
  tiCatalogue: "راجع الفحوصات والأسعار", tiCatalogueHint: "أنشأ التسجيل فحصًا وجهازًا لكل نوع؛ عدّلها.", tiPlan: "اختر باقتك", tiPlanHint: "تبدأ على لايت؛ رقِّ الباقة عندما تكون جاهزًا.",
  tiConnect: "اعرض مركزك على كيورلي (اختياري)", tiConnectHint: "يجدك المرضى ويحجزون على كيورلي بعد الموافقة.", tiCredentials: "سجّل تراخيص أخصائيي الأشعة", tiCredentialsHint: "لا يوقّع التقرير إلا ترخيص موثّق وساري.",
  tiTemplates: "راجع قوالب التقارير", tiTemplatesHint: "قوالب عربية وإنجليزية جاهزة لكل نوع فحص.", tiMachines: "حدّد عنوان AE لكل جهاز", tiMachinesHint: "ليقرأ الجهاز قائمة عمله.",
  tiPatient: "سجّل مريضًا", tiPatientHint: "ابحث أولًا: يُكتشف التكرار.", tiBooking: "احجز فحصًا", tiBookingHint: "اختر موعدًا متاحًا من التقويم.", tiSchedule: "راجع جدول اليوم",
  tiWorklist: "افتح قائمة عملك", tiReporting: "اكتب تقرير أول فحص", tiCritical: "تعرّف على النتائج الحرجة", tiCriticalHint: "تُصعَّد حتى يؤكد أحد استلامها.",
  tiBilling: "راجع الرسوم والفواتير", tiClaims: "تابع مطالبات التأمين", tiKpis: "اقرأ لوحة الإدارة",
  tsOverview: "اليوم في لمحة", tsOverviewBody: "الفحوصات وزمن الإنجاز والفواتير والنتائج الحرجة المفتوحة للتواريخ التي تختارها.", tsStaff: "دعوة الفريق", tsStaffBody: "أضف رقم هاتف ودورًا. يسجّل الشخص الدخول بكيورلي باسبورت ويُربط في أول مرة.",
  tsPlan: "باقتك", tsPlanBody: "باقتك وموعد التجديد ووسيلة الدفع. رقِّ الباقة من هنا عند تحديد السعر.", tsPacs: "نظام PACS", tsPacsBody: "اربط كيورلي راديولوجي بأرشيف DICOMweb الخاص بك. تُحفظ بيانات الدخول كمراجع أسرار فقط.",
  tsConnect: "سوق كيورلي", tsConnectBody: "أكمل الخطوات وأرسل الطلب. تراجعه كيورلي قبل ظهور مركزك.", tsCredentials: "اعتمادات الفريق", tsCredentialsBody: "يُدخل مدير الترخيص ويوثّقه مدير ثانٍ.",
  tsTemplates: "قوالب التقارير", tsTemplatesBody: "اختر قالبًا لكل نوع فحص ولغة.", tsPatient: "المرضى", tsPatientBody: "ابحث بالاسم أو الهاتف أو الرقم القومي قبل التسجيل.",
  tsBooking: "حجز جديد", tsBookingBody: "اختر المريض والفحص وموعدًا متاحًا.", tsCalendar: "التقويم", tsCalendarBody: "يوم كل جهاز؛ المواعيد المتاحة قابلة للنقر.",
  tsSchedule: "جدول اليوم", tsScheduleBody: "قائمة اليوم لكل جهاز.", tsWorklist: "قائمة عمل الفني", tsWorklistBody: "الفحوصات المنتظرة للتصوير بالترتيب.",
  tsReporting: "قائمة التقارير", tsReportingBody: "افتح الفحص، اكتب أو اختر قالبًا، ثم وقّع.", tsCritical: "النتائج الحرجة", tsCriticalBody: "النتائج المُبلغ عنها وتأكيد استلامها.",
  tsBilling: "الرسوم والفواتير", tsBillingBody: "صفِّ حسب الحالة؛ الاسترداد يحتاج سببًا.", tsClaims: "مطالبات التأمين", tsClaimsBody: "المطالبات وحالتها مع كل جهة دفع.", tsKpis: "اللوحة", tsKpisBody: "الأحجام وزمن الإنجاز والغياب، مع التصدير.",
  doc_national_id: "الرقم القومي للمالك", doc_commercial_registration: "السجل التجاري", doc_tax_registration_card: "البطاقة الضريبية", doc_facility_licence: "ترخيص المنشأة", doc_radiation_safety: "شهادة الأمان الإشعاعي",
  doc_professional_licence: "ترخيص مزاولة المهنة", doc_commercial_registry_entry: "قيد السجل التجاري", doc_moh_facility: "سجل المنشأة بوزارة الصحة", doc_radiation: "ترخيص الإشعاع", doc_ems_licence: "ترخيص الخدمات الطبية", doc_bank_proof: "إثبات الحساب البنكي",
  cxTitle: "سوق كيورلي (كيورلي كونكت)", cxHint: "اعرض مركزك على كيورلي ليجده المرضى ويحجزوا فيه. أكمل كل خطوة ثم أرسل الطلب؛ تراجعه كيورلي قبل أي ظهور.", cxProgress: "التقدم",
  cxPayout: "اسم حساب التحويل (لا تكتب رقم حساب بنكي)", cxSave: "حفظ", cxTerms: "قبول شروط سوق كيورلي", cxTermsDone: "تم قبول الشروط.", cxEnrolment: "رمز التسجيل من كيورلي", cxEmail: "بريد للتواصل (اختياري)",
  cxSend: "إرسال الطلب إلى كيورلي", cxSendTitle: "إرسال الطلب إلى كيورلي؟", cxSendBody: "تستلم كيورلي قائمة فحوصات مركزك وحالة التراخيص وبيانات التواصل. يراجعه شخص في كيورلي؛ لا يظهر شيء قبل ذلك.", cxSent: "تم إرسال الطلب. ستراجعه كيورلي.",
  cxCredsOnce: "هذه البيانات تظهر مرة واحدة فقط. احفظها الآن في مدير الأسرار لديك؛ لا يمكن عرضها مجددًا.", cxClientKey: "مفتاح العميل", cxClientSecret: "سر العميل", cxWebhookSecret: "سر الإشعارات",
  cxPolicy: "ما ستطلبه كيورلي", cxPolicyHint: "إرشاد من سياسة مقدمي الخدمة في كيورلي لمراكز الأشعة في سوقك. هو إرشاد فقط: القرار لشخص في كيورلي.", cxDocuments: "المستندات", cxCredentials: "الاعتمادات", cxRequired: "مطلوب", cxOptional: "اختياري",
  cxRisk: "مستوى المراجعة", cxDecision: "تراجع كيورلي دائمًا يدويًا: لا يُعتمد شيء تلقائيًا.", risk_LOW: "عادي", risk_MEDIUM: "مُعزّز", risk_HIGH: "مراجعة كاملة",
  cxs_STANDALONE: "لم يبدأ", cxs_CONSENTED: "قيد الإعداد", cxs_REQUESTED: "بانتظار كيورلي", cxs_CHANGES_REQUESTED: "مطلوب تعديلات", cxs_REJECTED: "لم يُقبل", cxs_APPROVED: "ظاهر على كيورلي", cxs_PAUSED: "متوقف مؤقتًا",
  cxt_done: "تم", cxt_action_needed: "مطلوب", cxt_waiting_kiorly: "بانتظار كيورلي", cxt_blocked: "ليس بعد",
  cxk_facility: "إعداد الفرع", cxk_catalogue: "قائمة الفحوصات", cxk_price_list: "تسعير كل الفحوصات", cxk_licence: "تسجيل ترخيص المنشأة وترخيص الإشعاع", cxk_payout: "اسم حساب التحويل", cxk_terms: "شروط السوق", cxk_request: "إرسال الطلب", cxk_live: "الظهور على كيورلي",
  cxh_licence: "سجّل ترخيص المنشأة وترخيص الإشعاع لكل فرع من الإعدادات.", cxh_price_list: "حدّد سعرًا لكل فحص في القائمة.",
  paneHead: "مركز الأشعة كله في مكان واحد", paneSub: "الحجوزات وقوائم العمل والتقارير والفواتير، متصلة بنظام PACS الخاص بك وبكيورلي.",
  hl1: "قوائم العمل والتقارير", hl1d: "قوائم عمل الفني وأخصائي الأشعة، تقارير منظمة، واعتماد.", hl2: "الحجوزات والاستقبال", hl2d: "حجز عبر الإنترنت، وطابور، وتسجيل حضور ذاتي.",
  hl3: "الفواتير والتأمين", hl3d: "الفواتير والمطالبات والتسويات.", paneTrust: "تسجيل دخول آمن بكيورلي باسبورت", byKiorlyCaps: "من سوق كيورلي", productName: "كيورلي راديولوجي",
  e_NO_ACTIVE_PRICE: "لا يوجد سعر لهذه الباقة في سوقك بعد. ستؤكده كيورلي.", e_PLAN_REQUIRED: "اختر باقة مدفوعة.", e_ALREADY_PAID: "المركز على باقة مدفوعة بالفعل.", e_PAN_NOT_ACCEPTED: "لا تُدخل أرقام البطاقات هنا أبدًا.",
});
Object.assign(T.en, {
  helpTab: "Guides", helpTitle: "Step-by-step guides", helpSubtitle: "Short guides for the work your role does in Kiorly Radiology. Each one can open the screen it describes.",
  helpSearch: "Search guides", helpShown: "Guides shown", helpDraft: "Draft translation", helpFallback: "Shown in English", helpNeedsFeature: "Needs a feature that may be switched off",
  helpOpen: "Open this screen", helpAppliesWhen: "Applies when", helpEmpty: "No guide matches your search.", helpNone: "There are no guides for your role yet.", helpLoadFailed: "The guides could not be loaded. Try again.",
});
Object.assign(T.ar, {
  helpTab: "الأدلة", helpTitle: "أدلة خطوة بخطوة", helpSubtitle: "أدلة قصيرة لما يقوم به دورك في كيورلي راديولوجي. يمكن لكل دليل فتح الشاشة التي يشرحها.",
  helpSearch: "ابحث في الأدلة", helpShown: "الأدلة المعروضة", helpDraft: "ترجمة مسودة", helpFallback: "معروض بالإنجليزية", helpNeedsFeature: "يحتاج إلى ميزة قد تكون متوقفة",
  helpOpen: "افتح هذه الشاشة", helpAppliesWhen: "ينطبق عندما", helpEmpty: "لا يوجد دليل يطابق بحثك.", helpNone: "لا توجد أدلة لدورك بعد.", helpLoadFailed: "تعذّر تحميل الأدلة. حاول مرة أخرى.",
});
/** Hides every section whose feature is off for this centre (GA: base modules are on unless the centre switched them off; gated ones stay hidden). */
async function applyFeatures() {
  let flags = {};
  try { flags = (await api("GET", "/v1/features")).flags ?? {}; } catch { return; } // no session or no permission: leave the page as it is
  for (const n of document.querySelectorAll("[data-feature]")) n.hidden = flags[n.dataset.feature] !== true;
}
$("#signupform").addEventListener("submit", async (ev) => {
  ev.preventDefault(); const f = ev.currentTarget; const err = $("#signuperr"); err.textContent = ""; $("#signupdone").textContent = "";
  const modalities = [...f.querySelectorAll("[name=modalities]:checked")].map((x) => x.value);
  if (!modalities.length) { err.textContent = tr("suPickOne"); return; }
  if (!f.reportValidity()) return;
  const body = { centreName: f.centreName.value, ownerName: f.ownerName.value, ownerPhone: f.ownerPhone.value, modalities, ...(f.branchName.value.trim() ? { branchName: f.branchName.value } : {}) };
  try { await api("POST", "/v1/public/signup", body); f.reset(); $("#signupdone").textContent = tr("suDone"); } catch (e) { err.textContent = errText(e); }
});
const money = (minor, cur) => fmtMoney(lang, minor, cur, "en-EG");
const day = (v) => (v ? new Intl.DateTimeFormat(intl(lang, "en-GB"), { dateStyle: "medium" }).format(new Date(v)) : "—");
async function loadSubscription() {
  const box = $("#subbox"); let v;
  try { v = await api("GET", "/v1/subscription"); } catch (e) { box.replaceChildren(el("p", errText(e), "hint")); return; }
  const line = (k, val) => { const r = el("div", undefined, "row"); r.append(el("span", tr(k), "muted"), el("strong", val)); return r; };
  const parts = [line("subPlan", tr(`plan_${v.edition}`)), line("subStatus", tr(`st_${v.status}`))];
  if (!v.onFreePlan) parts.push(line(v.renewsOn ? "subRenews" : "subEnds", day(v.renewsOn ?? v.endsOn ?? v.currentPeriodEnd)));
  parts.push(line("subPayment", v.paymentMethod ? `${v.paymentMethod.brand ?? ""} •••• ${v.paymentMethod.last4}`.trim() : tr("subNoPayment")));
  for (const pl of v.plans ?? []) {
    const card = el("div", undefined, "item"); card.append(el("strong", tr(`plan_${pl.edition}`)));
    if (pl.edition !== "LITE") card.append(el("span", pl.prices.length ? pl.prices.map((x) => `${money(x.amountMinor, x.currency)} ${tr(`per${x.interval}`)}`).join(" · ") : tr("subPriceTbc"), "muted"));
    if (pl.relation === "CURRENT") card.append(el("span", tr("subCurrent"), "tag"));
    else if (pl.relation === "UPGRADE" && v.isOwner && v.onFreePlan) {
      const b = el("button", tr("subUpgrade"), "btn primary sm"); b.type = "button";
      b.addEventListener("click", async () => { try { const r = await api("POST", "/v1/subscription/activate", { edition: pl.edition }); note(tr(r.needsPaymentMethod ? "subNeedsPayment" : "subActivated")); void loadSubscription(); } catch (e) { note(errText(e), true); } });
      card.append(b);
    }
    parts.push(card);
  }
  if (v.isOwner && v.canChangeAutoRenew && !v.onFreePlan) {
    const b = el("button", tr(v.autoRenew ? "subAutoOff" : "subAutoOn"), "btn secondary sm"); b.type = "button";
    b.addEventListener("click", async () => {
      if (v.autoRenew && !(await confirmAction(tr, { title: "subAutoOffTitle", body: "subAutoOffBody", confirmKey: "subAutoOffOk" }))) return;
      try { await api("POST", "/v1/subscription/auto-renew", { enabled: !v.autoRenew, confirmDowngrade: true }); void loadSubscription(); } catch (e) { note(errText(e), true); }
    });
    parts.push(b);
  }
  box.replaceChildren(...parts);
}
initSchedule({ api, tr, errText, el, $, getLang: () => lang });
const quality = initQuality({ api, tr, errText, el, $, toast: note, getToken: () => token });
const ops = initOps({ api, tr, errText, el, $, toast: note, getLang: () => lang });
ris = initRis({ api, tr, errText, el, $, getLang: () => lang, T, show, quality, onSignedOut: () => { token = ""; sessionUi(); } });
initIntegrations({ api, tr, errText, el, $, show, getLang: () => lang, confirm: (o) => confirmAction(tr, o) });
connect = initConnect({ api, tr, errText, el, $, confirm: (o) => confirmAction(tr, o) });
// OB-32: the shared Kiorly guided tour and checklist (KVF), with the Radiology role paths; steps of switched-off features are skipped
tour = initTour({ content: RADIOLOGY_TOUR, t: tr, getFeatures: async () => (await api("GET", "/v1/features")).flags ?? {}, roleOf: () => radiologyRoleOf((x) => ris?.can?.(x) ?? false), storageKey: "rm_tour", mount: $("#kuitour"),
  showTab: (k) => document.querySelector(`[data-tab="${k}"]`)?.click() });
$("#helpbtn").addEventListener("click", () => void tour?.open());
wireTabs((t) => t.click());
document.addEventListener("kx-lang", () => { const sel = document.querySelector("[data-tab][aria-selected=true]"); void ris?.refresh[sel?.dataset.tab]?.(); });
const ppReturn = window.kiorlyPassport?.pending();
// Rollout flags come from the public config. A saved or linked French or Spanish choice applies only once its flag is ON; otherwise the saved Arabic or English choice stands.
try { const r = await fetch("/v1/auth/config", { signal: AbortSignal.timeout(2000) }); if (r.ok) { const c = await r.json(); setRollout(c.i18n); const want = initialLang({ url: new URLSearchParams(location.search).get("lang"), device: readDevice(), system: navigator.languages }); if (want !== lang && selectable().includes(want)) { await loadExtra(want); lang = want; } } } catch { /* config unreachable: Arabic and English only */ }
applyLang(); if (ppReturn) void finishPassport(ppReturn); else sessionUi(); if (token && !ppReturn) { $("#who").textContent = T[lang].ready; const sel = document.querySelector("[data-tab][aria-selected=true]"); if (sel?.dataset.tab === "overview") void ris.refresh.overview(); }
