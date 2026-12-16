import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { sealedPdf, type SealedDoc } from "../src/sealed-document.ts";
import { toWinAnsiBytes } from "../src/pdf-winansi.ts";

const base: SealedDoc = {
  centreName: "Kiorly Imaging", patientName: "Test Patient", patientDob: "1980-01-01", accession: "ACC-0001", modality: "CT", procedure: "CT chest",
  language: "en", technique: "Axial slices.", findings: "No acute finding.", impression: "Normal study.", versionNo: 1, kind: "ORIGINAL", reason: null,
  signedBy: "Dr Test", signedAt: "2026-12-16T10:00:00Z", contentHash: "a".repeat(64), verificationCode: "ABCD-1234", verifyUrl: "https://example.test/v/ABCD-1234", state: "SIGNED",
};
const text = (b: Buffer) => b.toString("latin1");

test("fr/es text is drawn as Windows-1252 bytes instead of throwing (’ œ € « » ¿ ¡ é è ê à ç ù ñ)", () => {
  const pdf = sealedPdf({ ...base, centreName: "Centre d’imagerie Œuvre", patientName: "José Núñez", findings: "Épanchement « modéré » à l’étage; coût 25 € ¿Dónde? ¡Sí! garçon où", impression: "Pas d’œdème." });
  const s = text(pdf);
  for (const needle of ["d\x92imagerie", "\x8cuvre", "Jos\xe9 N\xfa\xf1ez", "\xab mod\xe9r\xe9 \xbb", "l\x92\xe9tage", "25 \x80", "\xbfD\xf3nde? \xa1S\xed!", "gar\xe7on o\xf9", "d\x92\x9cd\xe8me"]) assert.ok(s.includes(needle), JSON.stringify(needle));
  assert.ok(s.includes("/WinAnsiEncoding"));
  assert.ok(!s.includes("mod?r?") && !s.includes("d?imagerie") && !s.includes("25 ?"), "no '?' replacement glyphs");
});

test("U+202F / NBSP / bidi marks do not throw: space-likes become a space, NBSP kept, marks dropped", () => {
  assert.equal(toWinAnsiBytes("12 345 x"), "12 345 x");
  assert.equal(toWinAnsiBytes("10 mg"), "10 mg");
  assert.equal(toWinAnsiBytes("⁦A-1⁩"), "A-1");
  assert.doesNotThrow(() => sealedPdf({ ...base, findings: "Volume 1 234 mL" }));
});

test("characters outside WinAnsi fail safe with PDF_FONT_REQUIRED (never '?' or a wrong glyph)", () => {
  for (const bad of ["ال", "中文", "\u{1f600}", "\u0081", "Ā"]) {
    assert.equal(toWinAnsiBytes(`ok ${bad}`), null);
    assert.throws(() => sealedPdf({ ...base, findings: `ok ${bad}` }), (e: unknown) => (e as { code?: string }).code === "PDF_FONT_REQUIRED");
    assert.throws(() => sealedPdf({ ...base, accession: `A${bad}` }), (e: unknown) => (e as { code?: string }).code === "PDF_FONT_REQUIRED");
  }
  assert.throws(() => sealedPdf({ ...base, language: "ar" }), (e: unknown) => (e as { code?: string }).code === "PDF_FONT_REQUIRED");
});

test("ASCII and Latin-1 output is unchanged (pinned by hash; same digest produced by the pre-change writer)", () => {
  const ascii = sealedPdf(base);
  const latin1 = sealedPdf({ ...base, patientName: "Zoë François", findings: "Café « ok » ¿¡ 10 mg" });
  assert.equal(createHash("sha256").update(ascii).digest("hex"), "f91f6c5f17a5172fbe9bd84dc408e2bd847c67a5cad55c732102ebe63500835d");
  assert.equal(createHash("sha256").update(latin1).digest("hex"), "90ed69b42115cd4b27f6c79291fcc2ffed38b74705866a4db70b1bf9a2bbe7c9");
});
