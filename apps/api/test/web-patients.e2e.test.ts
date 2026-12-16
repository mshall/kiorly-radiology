import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** The static Patients workspace (look up, register, Kiorly Passport scan): strict-CSP compatible, EN and AR in step, every data-i key defined. No browser needed. */
const WEB = new URL("../../web/public/", import.meta.url);
// js = app.js plus ux.js, which carries the shared EN/AR strings (UX audit)
const html = readFileSync(new URL("index.html", WEB), "utf8"), js = readFileSync(new URL("app.js", WEB), "utf8") + "\n" + readFileSync(new URL("ux.js", WEB), "utf8"), css = readFileSync(new URL("app.css", WEB), "utf8") + "\n" + readFileSync(new URL("kiorly-ui.css", WEB), "utf8");
const keysOf = (src: string, lang: "en" | "ar") => {
  const out = new Set<string>();
  for (const m of src.matchAll(new RegExp(`(?:${lang}:\\s*\\{|Object\\.assign\\(T\\.${lang},\\s*\\{)([\\s\\S]*?)\\}\\)?[,;]?\\s*(?:\\n|$)`, "g"))) for (const k of m[1]!.matchAll(/([A-Za-z_][A-Za-z0-9_]*):\s*"/g)) out.add(k[1]!);
  return out;
};

test("strict CSP compatible: no inline script, style or event handler; text is written with textContent only", () => {
  assert.equal(/<script(?![^>]*\bsrc=)/i.test(html), false); assert.equal(/\sstyle=|\son[a-z]+=/i.test(html), false);
  assert.equal(/innerHTML|insertAdjacentHTML|outerHTML|document\.write|eval\(|new Function/.test(js), false);
  assert.equal(/style\.cssText|setAttribute\(["']style/.test(js), false);
  assert.ok(!/https?:\/\//.test(html + css), "no third-party origins");
});

test("Arabic and English dictionaries have the same keys and every data-i key and tr() key exists", () => {
  const en = keysOf(js, "en"), ar = keysOf(js, "ar");
  assert.ok(en.size > 80); assert.deepEqual([...en].sort(), [...ar].sort());
  for (const m of html.matchAll(/data-i="([^"]+)"/g)) assert.ok(en.has(m[1]!), `data-i ${m[1]}`);
  for (const m of js.matchAll(/\btr\("([A-Za-z_]+)"\)/g)) assert.ok(en.has(m[1]!), `tr ${m[1]}`);
  for (const k of ["PASSPORT_TOKEN_INVALID", "PASSPORT_TOKEN_EXPIRED", "PASSPORT_TOKEN_REPLAYED", "PASSPORT_TOKEN_REVOKED", "PASSPORT_WRONG_SCOPE", "PASSPORT_GRANT_REQUIRED", "PASSPORT_DISABLED", "PASSPORT_NOT_AVAILABLE", "PASSPORT_UNREACHABLE", "PASSPORT_NOT_CONNECTED", "PASSPORT_REF_ALREADY_LINKED", "PATIENT_LINKED_TO_OTHER_PASSPORT", "PATIENT_ALREADY_EXISTS", "DUPLICATE_SUSPECTED", "NATIONAL_ID_INVALID"]) assert.ok(en.has(`e_${k}`), k);
});

test("accessibility structure: labelled controls, live regions, keyboard-operable buttons, dark mode and RTL tokens", () => {
  const patients = html.slice(html.indexOf('id="patients"'), html.indexOf('id="tech"'));
  assert.ok(/role="status"/.test(patients) && /aria-live="polite"/.test(patients));
  for (const m of patients.matchAll(/<input[^>]*name="(\w+)"/g)) assert.ok(new RegExp(`<label[^>]*>[\\s\\S]*?name="${m[1]}"`).test(patients), `label for ${m[1]}`);
  assert.ok(/<video[^>]*aria-label=/.test(patients)); assert.ok(/:root\[data-theme="dark"\]/.test(css) && !/prefers-color-scheme/.test(css)); assert.ok(/@media \(pointer: coarse\)[\s\S]*min-block-size: 44px/.test(css)); // 4 Dec 2026: light by default, dark by choice; 44px on touch
  assert.ok(/documentElement\.dir = dirOf\(lang\)/.test(js)); // dirOf() comes from locale.js; only Arabic is RTL
});
