import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** Static checks for the Integrations workspace (no browser): strict CSP, bilingual completeness, every API error code has a message, secrets never rendered. */
const WEB = new URL("../../web/public/", import.meta.url), SRC = new URL("../src/", import.meta.url), AD = new URL("../../../packages/adapters/src/", import.meta.url);
const html = readFileSync(new URL("index.html", WEB), "utf8"), app = readFileSync(new URL("app.js", WEB), "utf8") + "\n" + readFileSync(new URL("ux.js", WEB), "utf8"), ix = readFileSync(new URL("integrations.js", WEB), "utf8"), css = readFileSync(new URL("app.css", WEB), "utf8") + "\n" + readFileSync(new URL("kiorly-ui.css", WEB), "utf8");
const keys = (lang: "en" | "ar") => { const out = new Set<string>(); for (const m of app.matchAll(new RegExp(`(?:${lang}:\\s*\\{|Object\\.assign\\(T\\.${lang},\\s*\\{)([\\s\\S]*?)\\}\\)?[,;]?\\s*(?:\\n|$)`, "g"))) for (const k of m[1]!.matchAll(/([A-Za-z_][A-Za-z0-9_]*):\s*"/g)) out.add(k[1]!); return out; };
const en = keys("en"), ar = keys("ar");

test("integrations.js: strict CSP compatible, text via textContent only, no secret is ever rendered or stored in the browser", () => {
  assert.equal(/innerHTML|insertAdjacentHTML|outerHTML|document\.write|eval\(|new Function|\.cssText|setAttribute\(["']style/.test(ix), false);
  assert.equal(/localStorage|sessionStorage/.test(ix), false, "no browser storage of integration data");
  assert.equal(/\.value\s*=\s*(r|res|data)\.(value|secret|password)/.test(ix), false);
  assert.ok(/noopener/.test(ix), "viewer opens with noopener");
  assert.ok(!/\sstyle=|\son[a-z]+=/i.test(html));
  const sec = html.slice(html.indexOf('id="ixsecretform"'), html.indexOf("</form>", html.indexOf('id="ixsecretform"')));
  assert.ok(/name="value" type="password" autocomplete="new-password"/.test(sec));
});

test("every data-i key and tr() key in the Integrations markup and script exists in English and Arabic, with identical key sets", () => {
  assert.deepEqual([...en].sort(), [...ar].sort());
  for (const m of html.matchAll(/data-i="([^"]+)"/g)) assert.ok(en.has(m[1]!), `data-i ${m[1]}`);
  for (const m of ix.matchAll(/\btr\("([A-Za-z_]+)"\)/g)) assert.ok(en.has(m[1]!), `tr ${m[1]}`);
  for (const p of [["ixa_", ["PENDING", "DONE", "FAILED", "DEAD", "CANCELLED"]], ["ixe_", ["PENDING", "UPLOADING", "FAILED", "DONE", "DEAD", "CANCELLED"]], ["ixds_", ["NOT_CONNECTED", "CONNECTED", "DISABLED", "AUTH_LOST"]]] as const) for (const s of p[1]) assert.ok(en.has(p[0] + s) && ar.has(p[0] + s), p[0] + s);
});

test("every error code the integration endpoints can raise has a message in both languages (or is a generic one already handled)", () => {
  const files = [readFileSync(new URL("pacs-integration.ts", SRC), "utf8"), readFileSync(new URL("drive-integration.ts", SRC), "utf8"), readFileSync(new URL("dicomweb.ts", AD), "utf8"), readFileSync(new URL("gdrive.ts", AD), "utf8"), readFileSync(new URL("secrets.ts", AD), "utf8")].join("\n");
  const codes = new Set([...files.matchAll(/DomainError\("([A-Z_]+)"/g)].map((m) => m[1]!));
  for (const k of ["DRIVE_FORBIDDEN", "DRIVE_QUOTA_EXCEEDED", "DRIVE_AUTH_REVOKED", "DRIVE_RATE_LIMITED", "DRIVE_TRANSIENT"]) codes.add(k);
  const generic = new Set(["NOT_FOUND", "FORBIDDEN", "UNAUTHENTICATED", "INVALID_TRANSITION", "STUDY_ASSOCIATION_MISMATCH", "SECRET_UNREADABLE", "SECRET_VALUE_INVALID", "SECRET_KEY_MISSING", "DRIVE_CONFIG", "DRIVE_REJECTED", "DRIVE_SESSION_LOST", "DRIVE_AUTH_EXPIRED", "DRIVE_AUTH_LOST", "DRIVE_INTERNAL", "REPORT_NOT_RELEASED", "OAUTH_STATE_EXPIRED"]);
  const missing = [...codes].filter((c) => !generic.has(c) && !(en.has("e_" + c) && ar.has("e_" + c)));
  assert.deepEqual(missing, [], `no message for: ${missing.join(", ")}`);
});

test("accessibility structure of the Integrations section: labelled controls, live regions, tab semantics, dark mode and RTL friendly CSS", () => {
  const sec = html.slice(html.indexOf('id="integrations"'), html.indexOf('<section aria-live="polite"><h2 data-i="result">'));
  assert.ok(/role="status"/.test(sec) && /aria-live="polite"/.test(sec));
  for (const m of sec.matchAll(/<input[^>]*?(?:name|id)="(\w+)"/g)) assert.ok(new RegExp(`<label[^>]*>[\\s\\S]{0,400}?(?:name|id)="${m[1]}"`).test(sec), `label for ${m[1]}`);
  assert.ok(/<button role="tab" data-tab="integrations"/.test(html));
  // 4 Dec 2026 (product decision): light theme by default; the dark theme (neutral grey) is the person's choice, never the operating system's; 44px targets on touch screens
  assert.ok(/:root\[data-theme="dark"\]/.test(css) && !/prefers-color-scheme/.test(css), "a dark theme exists and is never chosen from the operating system");
  assert.ok(/@media \(pointer: coarse\)[\s\S]*min-block-size: 44px/.test(css), "44px targets on touch screens");
  assert.equal(/margin-left|margin-right|padding-left|padding-right|text-align:\s*(left|right)/.test(css + ix), false, "logical properties only (RTL)");
});
