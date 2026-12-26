#!/usr/bin/env node
/**
 * Document Capture architecture fitness rule (W359 / DC-11, founder P0 24 Dec 2026).
 *
 * Fails when a NEW document camera, scanner, picker or canvas image encoder appears outside the shared Kiorly Document Capture SDK.
 * Dependency-free ESM: runs in the sparse `scripts/ci` job, in a unit test, and as a CLI. Canonical copy lives in the Clinic repo
 * (`scripts/ci/document-capture-fitness.mjs`); other repos adopt it as described in `_docs/document-capture/FITNESS_RULE.md`.
 *
 * Model
 *  - signals: textual sites that capture or encode an image (file input, capture attribute, getUserMedia, expo-camera, pickers, canvas encode ...)
 *  - exempt by detection (no allowlist row needed): QR/barcode scanning files, data-only file inputs (csv, xlsx, json, audio)
 *  - allowlist: one entry per file, EXACT per-signal counts (a new site fails, a removed site fails until the entry is lowered: ratchet),
 *    each entry has an id (inventory row), class, owner, and an expiry date or a permanent-exemption reference. No wildcards.
 *  - exemption classes: clinical photography, Aesthetics/calibrated capture, DICOM imaging, generic media, A/V session, QR/barcode, brand image,
 *    data import, generated output. Files of a clinical-original class may never contain a transformation site (canvas encode, enhance, crop).
 *
 * Usage: node scripts/ci/document-capture-fitness.mjs [--repo <root>] [--config <file>] [--allowlist <file>] [--today YYYY-MM-DD]
 */
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const SIGNALS = Object.freeze({
  FILE_INPUT: /type\s*=\s*["']file["']|type\s*:\s*["']file["']|\.type\s*=\s*["']file["']/g,
  CAPTURE_ATTR: /\bcapture\s*=\s*["{]/g,
  GET_USER_MEDIA: /getUserMedia\s*\(/g,
  IMAGE_CAPTURE_API: /\bnew\s+ImageCapture\b|\.takePhoto\s*\(/g,
  CANVAS_ENCODE: /\.(toBlob|convertToBlob)\s*\(/g,
  RN_CAMERA_IMPORT: /(?:from|require\s*\()\s*["'](?:expo-camera|react-native-vision-camera|react-native-camera)(?:\/[^"']*)?["']/g,
  RN_TAKE_PICTURE: /\btakePictureAsync\s*\(|\blaunchCameraAsync\s*\(|\bcamera\.takePhoto\s*\(/g,
  RN_PICKER_IMPORT: /(?:from|require\s*\()\s*["'](?:expo-image-picker|expo-document-picker|react-native-image-picker|react-native-document-picker|react-native-image-crop-picker)["']/g,
  SCANNER_LIB: /react-native-document-scanner|expo-document-scanner|VNDocumentCameraViewController|GmsDocumentScanning|@react-native-ml-kit\/document/g,
});
export const SIGNAL_IDS = Object.freeze(Object.keys(SIGNALS));

/** Signals that produce or change image bytes. Their presence disqualifies the QR/barcode auto-exemption. */
const IMAGE_PRODUCING = ["FILE_INPUT", "CANVAS_ENCODE", "RN_TAKE_PICTURE", "IMAGE_CAPTURE_API", "RN_PICKER_IMPORT", "SCANNER_LIB"];
const BARCODE_MARK = /\bBarcodeDetector\b|\bbarcodeScannerSettings\b|\bonBarcodeScanned\b/;
const DATA_ACCEPT_TOKEN = /^(\.(csv|xlsx|xls|json|sql|tsv)|text\/csv|application\/json|application\/sql|application\/vnd\.[\w.+-]+sheet|application\/vnd\.ms-excel|audio\/\*)$/i;

/** Exempt classes that need no migration. Everything else must be MIGRATE_TO_SDK with an owner and an expiry date. */
export const PERMANENT_CLASSES = Object.freeze([
  "CLINICAL_PHOTOGRAPHY",
  "AESTHETICS_CALIBRATED",
  "DICOM_IMAGING",
  "GENERIC_MEDIA",
  "AV_SESSION",
  "QR_BARCODE",
  "BRAND_IMAGE",
  "DATA_IMPORT",
  "GENERATED_OUTPUT",
  "SDK_HELPER_PENDING_RETIREMENT",
]);
/** Classes holding originals that must never be transformed (no canvas encode, no enhance/crop helper). */
export const ORIGINAL_CLASSES = Object.freeze(["CLINICAL_PHOTOGRAPHY", "AESTHETICS_CALIBRATED", "DICOM_IMAGING"]);
/** A capture or picker option that asks the platform to compress lossily (quality below 1). Never allowed in a clinical-original file. */
export const LOSSY_QUALITY = /\b(?:quality|compressImageQuality|imageQuality|compressionQuality)\s*:\s*(?:0?\.\d+|0)(?![\d.])/;
export const TRANSFORM_HELPER_IMPORT = /(?:enhance-image|crop-image|image-crop-dialog|camera-capture|enhanceImage|cropImage|downscale|recompress)/;

/** Remove comments so a doc comment that names getUserMedia is not a site. Keeps line numbers (block comments keep their newlines). */
export function stripComments(src) {
  let out = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  out = out.replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
  return out;
}

/** Scan one file's text. Returns findings with a line number and whether the site is auto-exempt. */
export function scanSource(text) {
  const src = stripComments(text);
  const lines = src.split("\n");
  const hits = [];
  for (const id of SIGNAL_IDS) {
    for (let i = 0; i < lines.length; i++) {
      const re = new RegExp(SIGNALS[id].source, "g");
      const n = (lines[i].match(re) || []).length;
      for (let k = 0; k < n; k++) hits.push({ signal: id, line: i + 1, exempt: null });
    }
  }
  const present = new Set(hits.map((h) => h.signal));
  const barcode = BARCODE_MARK.test(src);
  const imageProducing = IMAGE_PRODUCING.some((s) => present.has(s));
  for (const h of hits) {
    if (h.signal === "FILE_INPUT") {
      const window = lines.slice(Math.max(0, h.line - 3), h.line + 4).join(" ");
      const m = window.match(/\baccept\s*=\s*\{?\s*["'`]([^"'`]*)["'`]/);
      if (m) {
        const tokens = m[1].split(",").map((s) => s.trim()).filter(Boolean);
        if (tokens.length && tokens.every((t) => DATA_ACCEPT_TOKEN.test(t))) h.exempt = "DATA_IMPORT";
      }
    }
    if (barcode && !imageProducing && ["GET_USER_MEDIA", "RN_CAMERA_IMPORT", "CAPTURE_ATTR"].includes(h.signal)) h.exempt = "QR_BARCODE";
  }
  return { hits, hasTransformHelperImport: TRANSFORM_HELPER_IMPORT.test(src), hasLossyQuality: LOSSY_QUALITY.test(src) };
}

const SKIP_DIR = /(^|\/)(node_modules|dist|build|coverage|\.expo|\.next|e2e|__tests__|__mocks__|ios|android|\.git)(\/|$)/;
const SKIP_FILE = /\.(test|spec|node\.test|stories)\.(m?[tj]sx?|cjs)$|\.d\.ts$/;
const SCAN_EXT = /\.(m?[tj]sx?|cjs|html)$/;

export function listFiles(root, rel) {
  const base = join(root, rel);
  if (!existsSync(base)) return [];
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const r = relative(root, p).split(sep).join("/");
      if (SKIP_DIR.test(r)) continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (SCAN_EXT.test(name) && !SKIP_FILE.test(name)) out.push(r);
    }
  };
  if (statSync(base).isDirectory()) walk(base);
  else out.push(rel);
  return out.sort();
}

const isoDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** Validate the allowlist shape. Returns a list of error strings. */
export function validateAllowlist(allow) {
  const errs = [];
  if (!allow || !Array.isArray(allow.entries)) return ["allowlist: `entries` array missing"];
  const seen = new Set();
  const ids = new Set();
  for (const e of allow.entries) {
    const tag = `allowlist ${e?.id ?? "?"} (${e?.file ?? "?"})`;
    if (!e || typeof e.file !== "string" || !e.file) { errs.push(`${tag}: file missing`); continue; }
    if (/[*?[\]{}]/.test(e.file)) errs.push(`${tag}: wildcards are not allowed, list the exact file`);
    if (seen.has(e.file)) errs.push(`${tag}: duplicate entry for the file`);
    seen.add(e.file);
    if (!e.id || ids.has(e.id)) errs.push(`${tag}: id (inventory row) missing or duplicated`);
    ids.add(e.id);
    if (!e.owner || typeof e.owner !== "string") errs.push(`${tag}: migration owner missing`);
    if (!e.signals || typeof e.signals !== "object" || !Object.keys(e.signals).length) errs.push(`${tag}: signals missing`);
    for (const [s, n] of Object.entries(e.signals || {})) {
      if (!SIGNAL_IDS.includes(s)) errs.push(`${tag}: unknown signal ${s}`);
      if (!Number.isInteger(n) || n < 1) errs.push(`${tag}: count for ${s} must be a positive integer`);
    }
    if (e.class === "MIGRATE_TO_SDK") {
      if (!isoDate(e.expiry ?? "")) errs.push(`${tag}: MIGRATE_TO_SDK needs an ISO expiry date`);
      if (!e.expiryRef) errs.push(`${tag}: MIGRATE_TO_SDK needs expiryRef (tracker row)`);
    } else if (PERMANENT_CLASSES.includes(e.class)) {
      if (e.expiry != null) errs.push(`${tag}: a permanent exemption class carries no expiry date, use MIGRATE_TO_SDK for work that must move`);
      if (!e.expiryRef) errs.push(`${tag}: permanent exemption needs expiryRef (why it is exempt and who reviews it)`);
    } else errs.push(`${tag}: unknown class ${e.class}`);
  }
  return errs;
}

/**
 * Compare scanned files with the allowlist.
 * @param {Record<string, {hits: Array, hasTransformHelperImport: boolean, hasLossyQuality?: boolean}>} scanned file path -> scan result
 * @returns {{errors: string[], notes: string[]}}
 */
export function evaluate(scanned, allow, today) {
  const errors = [...validateAllowlist(allow)];
  const notes = [];
  const byFile = new Map((allow?.entries ?? []).map((e) => [e.file, e]));
  for (const [file, res] of Object.entries(scanned)) {
    const counted = {};
    const lineOf = {};
    for (const h of res.hits) {
      if (h.exempt) continue;
      counted[h.signal] = (counted[h.signal] ?? 0) + 1;
      (lineOf[h.signal] ??= []).push(h.line);
    }
    const entry = byFile.get(file);
    if (!Object.keys(counted).length) {
      if (entry) errors.push(`stale allowlist entry ${entry.id}: ${file} has no capture sites any more, delete the entry (ratchet)`);
      continue;
    }
    if (!entry) {
      for (const [s, n] of Object.entries(counted)) errors.push(`NEW unauthorised document capture implementation: ${file} (${s} x${n}, line ${lineOf[s].join(",")}). Use the shared Document Capture SDK (@kiorly/document-capture); QR/barcode, A/V, data imports and clinical photography are exempt classes only when registered in the allowlist with an owner.`);
      continue;
    }
    for (const s of SIGNAL_IDS) {
      const have = counted[s] ?? 0;
      const allowed = entry.signals?.[s] ?? 0;
      if (have > allowed) errors.push(`NEW capture site in allowlisted file ${file}: ${s} ${have} found, ${allowed} allowed (entry ${entry.id}, line ${lineOf[s].join(",")}). Use the SDK instead of adding one.`);
      else if (have < allowed) errors.push(`stale allowlist count for ${entry.id}: ${s} is ${have} in ${file} but the entry allows ${allowed}. Lower the count (ratchet).`);
    }
    if (ORIGINAL_CLASSES.includes(entry.class)) {
      if (counted.CANVAS_ENCODE) errors.push(`CLINICAL INTEGRITY: ${file} (${entry.class}) encodes an image on a canvas; originals must never be re-encoded, resized, cropped or enhanced`);
      if (res.hasTransformHelperImport) errors.push(`CLINICAL INTEGRITY: ${file} (${entry.class}) uses an enhance/crop/camera-capture helper; originals must never be transformed`);
    }
    if (ORIGINAL_CLASSES.includes(entry.class) && res.hasLossyQuality) errors.push(`CLINICAL INTEGRITY: ${file} (${entry.class}) asks the platform for lossy compression (quality below 1); a clinical original is captured at full quality, never recompressed`);
    if (entry.class === "MIGRATE_TO_SDK" && isoDate(entry.expiry ?? "") && today > entry.expiry) errors.push(`EXPIRED allowlist entry ${entry.id}: ${file} was due to move to the SDK by ${entry.expiry} (${entry.expiryRef}); migrate it or the owner must record a decision`);
  }
  for (const e of allow?.entries ?? []) {
    if (!(e.file in scanned)) errors.push(`stale allowlist entry ${e.id}: ${e.file} is not scanned or no longer exists, delete the entry (ratchet)`);
  }
  notes.push(`${Object.keys(scanned).length} files scanned, ${(allow?.entries ?? []).length} allowlist entries`);
  return { errors, notes };
}

export function runScan(root, config) {
  const scanned = {};
  const sdk = (config.sdkHomes ?? []).map((s) => s.replace(/\/?$/, "/"));
  for (const r of config.roots) {
    for (const f of listFiles(root, r)) {
      if (sdk.some((s) => f.startsWith(s))) continue; // the SDK is where capture belongs
      if ((config.ignoreFiles ?? []).includes(f)) continue;
      scanned[f] = scanSource(readFileSync(join(root, f), "utf8"));
    }
  }
  return scanned;
}

export function main(argv, now = new Date()) {
  const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
  const root = resolve(arg("--repo", process.cwd()));
  const here = fileURLToPath(new URL(".", import.meta.url));
  const config = JSON.parse(readFileSync(resolve(arg("--config", join(here, "document-capture-fitness.config.json"))), "utf8"));
  const allow = JSON.parse(readFileSync(resolve(arg("--allowlist", join(here, "document-capture-allowlist.json"))), "utf8"));
  for (const r of config.roots) if (!existsSync(join(root, r))) { console.error(`document-capture-fitness: scan root missing: ${r}`); return 2; }
  const today = arg("--today", now.toISOString().slice(0, 10));
  const { errors, notes } = evaluate(runScan(root, config), allow, today);
  for (const n of notes) console.log(`document-capture-fitness: ${n}`);
  if (errors.length) { for (const e of errors) console.error(`  FAIL ${e}`); console.error(`document-capture-fitness: ${errors.length} problem(s)`); return 1; }
  console.log("document-capture-fitness: ok");
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exit(main(process.argv.slice(2)));
