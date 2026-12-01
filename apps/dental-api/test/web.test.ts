import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const WEB = join(import.meta.dirname, "../../dental-web/public");
const js = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? js(join(d, e.name)) : e.name.endsWith(".js") ? [join(d, e.name)] : []));
const files = js(join(WEB, "js")); const src = files.map((f) => readFileSync(f, "utf8")).join("\n");
const { ROWS } = (await import(join(WEB, "js/dict.js"))) as { ROWS: [string, string, string][] };
const EN = new Map(ROWS.map((r) => [r[0], r[1]])), AR = new Map(ROWS.map((r) => [r[0], r[2]]));

test("every script parses (node --check) and none uses innerHTML, eval or an inline style attribute", () => {
  const tmp = mkdtempSync(join(tmpdir(), "kdchk-"));
  for (const f of files) { const copy = join(tmp, `${f.replace(/[\\/]/g, "_")}.mjs`); writeFileSync(copy, readFileSync(f)); const r = spawnSync(process.execPath, ["--check", copy]); assert.equal(r.status, 0, `${f}: ${r.stderr}`); }
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(/.test(src), "patient data must never be parsed as markup");
  assert.ok(!/style:\s*(?!null\b|"currency")\S/.test(src), "no inline style attribute (strict CSP)");
  assert.ok(!/<script(?![^>]*src=)/.test(readFileSync(join(WEB, "index.html"), "utf8")), "no inline script in the page");
});

test("i18n: every key used in the code exists in English and Arabic; Arabic strings are really Arabic; no duplicates", () => {
  const keys = new Set<string>(); for (const m of src.matchAll(/\bt\("([A-Za-z0-9_.\-]+)"/g)) keys.add(m[1]!);
  // keys passed through a variable (action tables)
  for (const k of ["ap.confirm", "ap.checkIn", "ap.seat", "ap.complete", "claims.submit", "claims.approve", "claims.approvePart", "claims.deny", "claims.resubmit", "claims.settle", "flag.enabled", "flag.imaging", "flag.marketplace", "flag.messaging", "flag.erx", "flag.patientApp", "flag.ai"]) keys.add(k);
  keys.delete("."); keys.delete("2d");
  const missing = [...keys].filter((k) => !EN.has(k) || !AR.has(k)); assert.deepEqual(missing, [], `missing translations: ${missing.join(", ")}`);
  assert.equal(new Set(ROWS.map((r) => r[0])).size, ROWS.length);
  const KEEP = new Set(["num.FDI", "num.UNIVERSAL", "eq.CBCT", "im.CBCT", "401"]);
  const notArabic = ROWS.filter((r) => !KEEP.has(r[0]) && !/[؀-ۿ]/.test(r[2]) ).map((r) => r[0]); assert.deepEqual(notArabic, []);
  // placeholders agree between languages
  for (const [k, en, ar] of ROWS) assert.deepEqual([...en.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), [...ar.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), `placeholders differ in ${k}`);
});

test("i18n: dynamic key families cover every value the server can send", async () => {
  const dom = await import("@kiorly/dental-domain"); const vf = await import("@kiorly/vertical-framework");
  const need = (prefix: string, values: readonly string[]) => { const m = values.filter((v) => !EN.has(`${prefix}.${v}`) || !AR.has(`${prefix}.${v}`)); assert.deepEqual(m, [], `${prefix}: ${m.join(", ")}`); };
  need("state", [...dom.PLAN_STATES, ...dom.PAYMENT_STATES, ...dom.INSURANCE_STATES, ...dom.APPOINTMENT_STATES, ...dom.RECALL_STATES, ...vf.WORK_ORDER_STATES, ...dom.ORTHO_STATES, ...dom.IMPLANT_STAGES, "ACTIVE", "MAINTENANCE", "OUT_OF_SERVICE", "PLANNED", "IN_PROGRESS", "DONE", "DEFERRED", "SIGNED", "ISSUED", "VOID", "PENDING"].filter((s, i, a) => a.indexOf(s) === i && s !== "PAID" || s === "PAID") as string[]);
  need("recall", dom.RECALL_KINDS); need("ck", dom.CONSENT_KINDS); need("fk", dom.ATTACHMENT_KINDS); need("mat", ["AMALGAM", "COMPOSITE", "GIC", "CERAMIC", "ZIRCONIA", "PFM", "GOLD", "TEMPORARY", "OTHER"]);
  need("pc", [...new Set(dom.PROCEDURES.map((p) => p.category))]); need("pm", dom.PAYMENT_METHODS); need("eq", ["AUTOCLAVE", "XRAY_INTRAORAL", "OPG", "CBCT", "INTRAORAL_SCANNER", "COMPRESSOR", "SUCTION", "CURING_LIGHT", "HANDPIECE", "APEX_LOCATOR"]);
  need("lab.ev", ["send", "vendor_accept", "vendor_reject", "start_production", "ship", "receive", "try_in", "adjust", "complete", "request_remake"]); need("im", Object.keys(dom.DICOM_MODALITY)); need("sr", ["CHEMICAL_INDICATOR_FAILED", "BIOLOGICAL_INDICATOR_FAILED", "BOWIE_DICK_FAILED", "PROGRAM_NOT_IN_POLICY", "TEMPERATURE_BELOW_POLICY", "HOLD_TIME_BELOW_POLICY"]);
  need("cd", ["RELEASED", "QUARANTINED", "FAILED", "RECALLED"]); need("ist", ["DRAFT", "UNPAID", "PARTIALLY_PAID", "PAID", "OVERPAID", "VOID"]);
  need("step", ["entitlement", "master-flag", "chairs", "fee-schedule", "consent-forms", "sterilization-policy", "autoclave", "minor-age"]); need("nav", ["today", "patients", "schedule", "recalls", "billing", "lab", "sterilization", "reports", "settings"]);
  need("pt", ["CROWN", "BRIDGE", "INLAY", "ONLAY", "VENEER", "COMPLETE_DENTURE", "PARTIAL_DENTURE", "IMPLANT_ABUTMENT", "IMPLANT_CROWN", "NIGHT_GUARD", "ALIGNER_SET", "RETAINER", "SURGICAL_GUIDE"]);
  // the localisation catalogue the server sends carries its own Arabic names for teeth, surfaces and conditions
  assert.equal(dom.dentitionTeeth("MIXED").length, 52); assert.match(dom.toothName(16, "ar"), /[؀-ۿ]/);
});
