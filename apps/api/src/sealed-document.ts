import { pdfDocument } from "@kiorly/engines";
import { DomainError } from "@kiorly/radiology-domain";
import { toWinAnsiBytes } from "./pdf-winansi.ts";
import { SEALED_ES, SEALED_FR, SEALED_LABELS_APPROVED } from "./sealed-labels-i18n.ts";
import type { ReportLanguage } from "@kiorly/radiology-domain";

/** Everything a sealed report document shows. No more than the report itself: no internal ids except the accession and the public verification code. */
export interface SealedDoc {
  centreName: string; patientName: string; patientDob: string; accession: string; modality: string; procedure: string;
  language: ReportLanguage; technique: string; findings: string; impression: string;
  versionNo: number; kind: "ORIGINAL" | "ADDENDUM" | "AMENDMENT"; reason: string | null;
  signedBy: string; signedAt: string; contentHash: string; verificationCode: string; verifyUrl: string; state: string;
  /** R08: the key images the radiologist marked (labels and positions; the images open through the viewer link). */ keyImages?: { label: string; seriesInstanceUid: string; sopInstanceUid: string; frame?: number; annotations?: { kind: string; text?: string }[] }[];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const L = {
  en: { title: "Radiology report", patient: "Patient", dob: "Date of birth", accession: "Accession", modality: "Modality", procedure: "Procedure", technique: "Technique", findings: "Findings", impression: "Impression", signed: "Electronically sealed by", on: "on", version: "Version", addendum: "Addendum", amendment: "Amendment (replaces earlier version)", reason: "Reason", verify: "Verify this report", code: "Verification code", hash: "Seal", superseded: "This version has been superseded by a newer version.", keyImages: "Key images", image: "Image", frame: "frame", marks: "marks", notice: "Seal = SHA-256 of the signed content. Anyone can check the code at the address above; the check shows that the report exists and is unchanged, never its contents." },
  ar: { title: "تقرير الأشعة", patient: "المريض", dob: "تاريخ الميلاد", accession: "رقم الفحص", modality: "نوع الفحص", procedure: "الإجراء", technique: "التقنية", findings: "النتائج", impression: "الانطباع", signed: "ختم إلكتروني من", on: "بتاريخ", version: "النسخة", addendum: "ملحق", amendment: "تعديل (يحل محل النسخة السابقة)", reason: "السبب", verify: "التحقق من هذا التقرير", code: "رمز التحقق", hash: "الختم", superseded: "تم استبدال هذه النسخة بنسخة أحدث.", keyImages: "الصور الرئيسية", image: "الصورة", frame: "الإطار", marks: "علامات", notice: "الختم هو SHA-256 للمحتوى الموقّع. يمكن لأي شخص فحص الرمز عبر العنوان أعلاه؛ يؤكد الفحص وجود التقرير وعدم تغييره دون إظهار محتواه." },
} as const;

/**
 * Labels around the report text. English and Arabic as before. French and Spanish labels are held (clinical and legal copy, NEEDS_NATIVE_REVIEW): until approved the
 * approved English labels are used, and the report text keeps the language its author wrote it in. The text itself is never translated or changed.
 */
type Labels = Record<keyof (typeof L)["en"], string>;
export const labelsFor = (lang: ReportLanguage): Labels => (lang === "ar" ? L.ar : lang === "fr" && SEALED_LABELS_APPROVED.fr ? (SEALED_FR as Labels) : lang === "es" && SEALED_LABELS_APPROVED.es ? (SEALED_ES as Labels) : L.en);
const dirFor = (lang: ReportLanguage) => (lang === "ar" ? "rtl" : "ltr");

/** Self-contained printable HTML (the browser prints it to PDF, which gives full Arabic shaping and RTL). No script, no external resource; a strict CSP applies. */
export function sealedHtml(d: SealedDoc): string {
  const t = labelsFor(d.language); const dir = dirFor(d.language);
  const para = (s: string) => esc(s).split(/\n{2,}/).map((x) => `<p>${x.replace(/\n/g, "<br>")}</p>`).join("");
  const kind = d.kind === "ADDENDUM" ? `<p class="flag">${t.addendum}${d.reason ? ` · ${t.reason}: ${esc(d.reason)}` : ""}</p>` : d.kind === "AMENDMENT" ? `<p class="flag">${t.amendment}${d.reason ? ` · ${t.reason}: ${esc(d.reason)}` : ""}</p>` : "";
  return `<!doctype html><html lang="${d.language}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t.title} ${esc(d.accession)}</title>
<style>:root{--ink:#1b1f3b;--indigo:#3730A3;--ocean:#0e7490;--coral:#e4572e;--line:#d6d9e8;--bg:#fff}@media (prefers-color-scheme:dark){:root{--ink:#f4f4f5;--line:#3f3f46;--bg:#2A2A2A;--indigo:#a5b4fc;--ocean:#67e8f9}}
body{font:16px/1.6 system-ui,"Segoe UI",Tahoma,"Noto Naskh Arabic",sans-serif;color:var(--ink);background:var(--bg);margin:0;padding:32px}main{max-width:780px;margin:auto}
header{border-bottom:3px solid var(--indigo);padding-bottom:12px;margin-bottom:16px}h1{margin:0;font-size:1.5rem;color:var(--indigo)}h2{font-size:1.05rem;color:var(--ocean);margin:20px 0 4px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:0}dt{color:var(--ocean);font-weight:600}dd{margin:0}.flag{background:#fdece6;color:#8a2c0d;padding:6px 10px;border-inline-start:4px solid var(--coral);border-radius:4px}
footer{margin-top:28px;border-top:1px solid var(--line);padding-top:12px;font-size:.85rem}code{direction:ltr;unicode-bidi:isolate;word-break:break-all}@media print{body{padding:0;background:#fff;color:#000}}</style></head><body><main>
<header><h1>${esc(d.centreName)} · ${t.title}</h1></header>${kind}${d.state === "SUPERSEDED" ? `<p class="flag">${t.superseded}</p>` : ""}
<dl><dt>${t.patient}</dt><dd>${esc(d.patientName)}</dd><dt>${t.dob}</dt><dd>${esc(d.patientDob)}</dd><dt>${t.accession}</dt><dd><code>${esc(d.accession)}</code></dd><dt>${t.modality}</dt><dd>${esc(d.modality)}</dd><dt>${t.procedure}</dt><dd>${esc(d.procedure)}</dd><dt>${t.version}</dt><dd>${d.versionNo}</dd></dl>
${d.technique ? `<h2>${t.technique}</h2>${para(d.technique)}` : ""}<h2>${t.findings}</h2>${para(d.findings)}<h2>${t.impression}</h2>${para(d.impression)}
${d.keyImages?.length ? `<h2>${t.keyImages}</h2><ol>${d.keyImages.map((k) => `<li><strong>${esc(k.label)}</strong> · ${t.image} <code>${esc(k.sopInstanceUid)}</code>${k.frame ? ` · ${t.frame} ${k.frame}` : ""}${k.annotations?.length ? ` · ${t.marks}: ${esc(k.annotations.map((a) => a.text ? `${a.kind} "${a.text}"` : a.kind).join(", "))}` : ""}</li>`).join("")}</ol>` : ""}
<footer><p>${t.signed} <strong>${esc(d.signedBy)}</strong> ${t.on} ${esc(d.signedAt)}</p><p>${t.verify}: <code>${esc(d.verifyUrl)}</code><br>${t.code}: <code>${esc(d.verificationCode)}</code><br>${t.hash}: <code>${esc(d.contentHash)}</code></p><p>${t.notice}</p></footer></main></body></html>`;
}

// ---------- minimal PDF writer (Latin-1 text, Helvetica). Arabic needs an embedded shaped font: use sealedHtml and print. ----------
const pdfStr = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
function wrap(text: string, max: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n/)) {
    let line = "";
    for (const w of para.split(/\s+/)) { if (!w) continue; if ((line + " " + w).trim().length > max) { if (line) out.push(line); line = w; } else line = (line + " " + w).trim(); }
    out.push(line);
  }
  return out;
}
export function sealedPdf(d: SealedDoc): Buffer {
  // W1-ENG-1: characters WinAnsi can draw (’ œ € « » ¿ ¡ é ñ ...) are mapped to their byte; anything outside WinAnsi still needs the font path and fails safe.
  const mapped: Record<string, string> = {};
  let drawable = d.language !== "ar";
  for (const k of ["centreName", "patientName", "patientDob", "accession", "modality", "procedure", "technique", "findings", "impression", "signedBy", "signedAt", "verifyUrl", "verificationCode", "contentHash", "reason"] as const) {
    const m = toWinAnsiBytes(d[k] ?? "");
    if (m == null) drawable = false; else mapped[k] = m;
  }
  if (!drawable) throw new DomainError("PDF_FONT_REQUIRED", "this report needs a shaped Arabic font: use the printable sealed document (HTML) instead");
  d = { ...d, ...mapped, reason: d.reason == null ? null : mapped.reason! };
  const lines: { t: string; size: number; gap?: number }[] = [];
  const add = (t: string, size = 10, gap = 0) => { for (const l of wrap(t, size > 12 ? 60 : 92)) lines.push({ t: l, size }); if (gap) lines.push({ t: "", size: gap }); };
  add(`${d.centreName} - Radiology report`, 15, 8);
  add(`Patient: ${d.patientName}   DOB: ${d.patientDob}`); add(`Accession: ${d.accession}   Modality: ${d.modality}`); add(`Procedure: ${d.procedure}   Version: ${d.versionNo}${d.kind !== "ORIGINAL" ? ` (${d.kind.toLowerCase()}${d.reason ? `: ${d.reason}` : ""})` : ""}`, 10, 8);
  if (d.technique) { add("Technique", 12); add(d.technique, 10, 6); }
  add("Findings", 12); add(d.findings, 10, 6); add("Impression", 12); add(d.impression, 10, 10);
  add(`Electronically sealed by ${d.signedBy} on ${d.signedAt}`, 9); add(`Verify: ${d.verifyUrl}`, 9); add(`Code: ${d.verificationCode}`, 9); add(`Seal (SHA-256): ${d.contentHash}`, 8);
  const pages: string[] = []; let cur: string[] = []; let y = 790;
  for (const l of lines) { const step = l.t ? l.size + 4 : l.size; if (y - step < 50) { pages.push(cur.join("\n")); cur = []; y = 790; } if (l.t) cur.push(`BT /F1 ${l.size} Tf 50 ${y} Td (${pdfStr(l.t)}) Tj ET`); y -= step; }
  pages.push(cur.join("\n"));
  const objs: string[] = []; const n = pages.length;
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${n} >>`;
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  pages.forEach((p, i) => { objs[4 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`; objs[5 + i * 2] = `<< /Length ${Buffer.byteLength(p, "latin1")} >>\nstream\n${p}\nendstream`; });
  let out = "%PDF-1.4\n"; const offs: number[] = [];
  for (let i = 1; i < objs.length; i++) { offs[i] = Buffer.byteLength(out, "latin1"); out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offs.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

// ---------- S17: shaped Arabic and Latin PDF through the shared @kiorly/engines document engine (font from the centre's licensed TrueType file) ----------
/**
 * A real PDF in the report's language: Arabic shaping and right-to-left layout, the sealed content, and the verification code with its QR (engine seal).
 * Needs the TrueType font the deployment supplies (RM_PDF_FONT_PATH, a licensed or OFL Arabic font; a human/infrastructure step). Without it the API keeps the
 * Latin-only PDF and the printable HTML. A character the font cannot draw is refused (PDF_FONT_REQUIRED), never drawn as an empty box.
 */
export function sealedPdfShaped(d: SealedDoc, font: pdfDocument.Font): Buffer {
  const t = labelsFor(d.language);
  const blocks: pdfDocument.Block[] = [
    { kind: "title", text: `${d.centreName} · ${t.title}` },
    { kind: "fields", rows: [[t.patient, d.patientName], [t.dob, d.patientDob], [t.accession, d.accession], [t.modality, d.modality], [t.procedure, d.procedure],
      [t.version, `${d.versionNo}${d.kind === "ADDENDUM" ? ` · ${t.addendum}` : d.kind === "AMENDMENT" ? ` · ${t.amendment}` : ""}`], ...(d.reason ? [[t.reason, d.reason] as [string, string]] : [])] },
    { kind: "rule" },
    ...(d.technique ? [{ kind: "heading" as const, text: t.technique }, { kind: "paragraph" as const, text: d.technique }] : []),
    { kind: "heading", text: t.findings }, { kind: "paragraph", text: d.findings },
    { kind: "heading", text: t.impression }, { kind: "paragraph", text: d.impression },
    { kind: "rule" },
    { kind: "paragraph", text: `${t.signed} ${d.signedBy} ${t.on} ${d.signedAt.replace("T", " ").slice(0, 16)} UTC`, size: 9 },
    { kind: "paragraph", text: `${t.hash}: ${d.contentHash}`, size: 8 },
    ...(d.state === "SUPERSEDED" ? [{ kind: "paragraph" as const, text: t.superseded }] : []),
    { kind: "paragraph", text: t.notice, size: 8 },
  ];
  try {
    return pdfDocument.renderPdf({ direction: dirFor(d.language), title: t.title, blocks, createdAt: d.signedAt }, font,
      { seal: { verificationCode: d.verificationCode, verifyUrl: d.verifyUrl, labels: { code: t.code, verify: t.verify, seal: t.hash } }, documentId: d.accession });
  } catch (e) { if ((e as { code?: string }).code === "FONT_MISSING_GLYPHS") throw new DomainError("PDF_FONT_REQUIRED", "the configured font cannot draw every character of this report"); throw e; }
}
