// Renders a sealed report document (JSON from the API) with DOM calls only. Used by the workspace, the share page and the verification page.
const L = {
  en: { title: "Radiology report", patient: "Patient", dob: "Date of birth", accession: "Accession", modality: "Modality", procedure: "Procedure", version: "Version", technique: "Technique", findings: "Findings", impression: "Impression", signed: "Electronically sealed by", on: "on", verify: "Verify this report", code: "Verification code", hash: "Seal", addendum: "Addendum", amendment: "Amendment (replaces earlier version)", reason: "Reason", superseded: "This version has been superseded by a newer version." },
  ar: { title: "تقرير الأشعة", patient: "المريض", dob: "تاريخ الميلاد", accession: "رقم الفحص", modality: "نوع الفحص", procedure: "الإجراء", version: "النسخة", technique: "التقنية", findings: "النتائج", impression: "الانطباع", signed: "ختم إلكتروني من", on: "بتاريخ", verify: "التحقق من هذا التقرير", code: "رمز التحقق", hash: "الختم", addendum: "ملحق", amendment: "تعديل (يحل محل النسخة السابقة)", reason: "السبب", superseded: "تم استبدال هذه النسخة بنسخة أحدث." },
};
export function renderDocument(d, el) {
  const t = L[d.language] ?? L.en; const root = el("article", undefined, "doc"); root.lang = d.language; root.dir = d.language === "ar" ? "rtl" : "ltr";
  root.append(el("h1", `${d.centreName} · ${t.title}`));
  if (d.kind !== "ORIGINAL") root.append(el("p", `${d.kind === "ADDENDUM" ? t.addendum : t.amendment}${d.reason ? ` · ${t.reason}: ${d.reason}` : ""}`, "flag"));
  if (d.state === "SUPERSEDED") root.append(el("p", t.superseded, "flag"));
  const dl = el("dl"); for (const [k, v] of [["patient", d.patientName], ["dob", d.patientDob], ["accession", d.accession], ["modality", d.modality], ["procedure", d.procedure], ["version", String(d.versionNo)]]) { dl.append(el("dt", t[k]), el("dd", v)); } root.append(dl);
  for (const [k, v] of [["technique", d.technique], ["findings", d.findings], ["impression", d.impression]]) if (v) { root.append(el("h3", t[k]), el("p", v)); }
  const f = el("footer"); f.append(el("p", `${t.signed} ${d.signedBy} ${t.on} ${d.signedAt}`), el("p", `${t.verify}: ${d.verifyUrl}`), el("p", `${t.code}: ${d.verificationCode}`), el("p", `${t.hash}: ${d.contentHash}`)); root.append(f);
  return root;
}
