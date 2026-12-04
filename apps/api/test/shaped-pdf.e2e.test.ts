// S17 shaped PDF: with the deployment's TrueType font the sealed report renders as a real PDF in its language (Arabic shaped, right to left) with the
// verification seal; without a font the Latin PDF stays and an Arabic report is refused (PDF_FONT_REQUIRED) in favour of the printable HTML.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { pdfDocument } from "@kiorex/engines";
import { buildSite, createWorld, draftFlow, rejectsCode, who } from "./helpers.ts";
import type { World } from "./helpers.ts";

const FONT = "/System/Library/Fonts/Supplemental/Arial Unicode.ttf"; // a real Arabic TrueType font, present on macOS developer machines
const worlds: World[] = []; after(async () => { for (const w of worlds) await w.close(); });
async function signedArabic(w: World) {
  const S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pdf" });
  const f = await draftFlow(w, S, "08");
  await w.app.saveReportDraft(f.rad, f.reportId, { language: "ar", technique: "تصوير مقطعي للرأس بدون صبغة", findings: "لا يوجد نزيف داخل الجمجمة. البطينات طبيعية الحجم.", impression: "فحص طبيعي (بيانات تجريبية)" });
  await w.app.signReport(f.rad, f.reportId); await w.app.releaseReport(f.rad, f.reportId);
  return { f, S };
}

test("no font configured: an Arabic report is refused as PDF (use the printable HTML), the HTML still renders", async () => {
  const w = await createWorld(); worlds.push(w); const { f } = await signedArabic(w);
  await rejectsCode(w.app.sealedDocument(f.rad, f.reportId, "pdf"), "PDF_FONT_REQUIRED");
  assert.match((await w.app.sealedDocument(f.rad, f.reportId, "html")).body.toString(), /تقرير الأشعة/);
});

test("with the deployment's Arabic TrueType font: a real shaped PDF with the verification seal", { skip: existsSync(FONT) ? false : "no Arabic TrueType font on this machine (CI supplies RM_PDF_FONT_PATH in a deployment, a human step)" }, async () => {
  const font = pdfDocument.parseTrueType(readFileSync(FONT), "ReportFont");
  const w = await createWorld(() => ({ pdfFont: font }) as never); worlds.push(w); const { f } = await signedArabic(w);
  const pdf = (await w.app.sealedDocument(f.rad, f.reportId, "pdf")).body as Buffer;
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-"); assert.ok(pdf.length > 2000);
  const text = pdf.toString("latin1"); assert.match(text, /FontFile2/, "the font is embedded"); assert.match(text, /ToUnicode/, "text stays searchable and copyable");
  const doc = await w.app.sealedDocumentJson(who.radiologist(f.rad.orgId), f.reportId); assert.ok(doc.document.verificationCode);
});
