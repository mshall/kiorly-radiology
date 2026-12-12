// Kiorly staff web design system (4 Dec 2026, rebranded 12 Dec 2026): one stylesheet owned here and shipped to Kiorly Dental inside the KVF tarball (web/, scripts/pack-kvf.ts, ADR-107); light theme by default, the dark theme is the Kiorly navy
// chosen by the person (never the operating system's setting); brand fonts served locally (strict CSP, no third-party origin).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const rad = (f: string) => new URL(`../apps/web/public/${f}`, import.meta.url);

test("the KVF pack ships the shared design system files (kiorly-dental serves them from the package)", () => {
  const pack = readFileSync(new URL("../scripts/pack-kvf.ts", import.meta.url), "utf8");
  for (const f of ["kiorly-ui.css", "kiorly-tokens.css", "kiorly-brand.css", "theme.js", "passport-pkce.js", "fonts", "brand"]) { assert.ok(pack.includes(`"${f}"`), `${f} is packed`); assert.ok(existsSync(rad(f)), f); }
});

test("light theme by default: the pages start light, theme.js applies dark only when it was chosen, no CSS follows the operating system", () => {
  for (const u of [rad]) {
    const html = readFileSync(u("index.html"), "utf8");
    assert.match(html, /<html[^>]*data-theme="light"/); assert.match(html, /<script src="theme\.js"><\/script>[\s\S]*<link rel="stylesheet" href="kiorly-ui\.css">/);
  }
  const js = readFileSync(rad("theme.js"), "utf8"); assert.match(js, /t === "dark" \? "dark" : "light"/); assert.doesNotMatch(js, /prefers-color-scheme/);
  for (const u of [rad]) assert.doesNotMatch(readFileSync(u("app.css"), "utf8") + readFileSync(u("kiorly-ui.css"), "utf8"), /prefers-color-scheme/);
});

test("the dark theme is the Kiorly navy (Unified Brand Identity V1.0), light indigo is #3730A3, and the retired #362FA2 is gone", () => { // brand-allow: legacy-record
  const css = readFileSync(rad("kiorly-ui.css"), "utf8");
  const dark = /:root\[data-theme="dark"\] \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  for (const [k, v] of [["--bg", "#101322"], ["--surface", "#191D30"], ["--surface-2", "#22273D"], ["--line", "#30364D"], ["--text", "#F1F5F9"]]) assert.match(dark, new RegExp(`${k}: ${v}`, "i"), `${k} is the navy ${v}`);
  assert.match(css, /--accent: #3730A3/); assert.match(css, /--accent: #4F46E5/);
  for (const f of ["kiorly-ui.css", "kiorly-cards.css", "kiorly-brand.css", "app.css", "index.html"]) assert.doesNotMatch(readFileSync(rad(f), "utf8"), /362fa2/i, `${f} has no retired colour`); // brand-allow: legacy-record
  assert.match(readFileSync(rad("index.html"), "utf8"), /<html[^>]*data-kiorly-product="radiology"/);
});

test("brand fonts are served locally with their licence", () => {
  // Kiorly type (_brand, founder 28 Nov 2026): Jost + IBM Plex Sans Arabic; Plus Jakarta Sans is the Kiorly face and is not shipped here
  for (const u of [rad]) for (const f of ["ibm-plex-sans-arabic-400", "ibm-plex-sans-arabic-600"]) assert.ok(existsSync(u(`fonts/${f}.woff2`)), f);
  for (const u of [rad]) for (const f of ["Jost_400Regular", "Jost_500Medium", "Jost_600SemiBold"]) assert.ok(existsSync(u(`brand/fonts/${f}.ttf`)), f);
  for (const u of [rad]) { assert.ok(existsSync(u("fonts/OFL.txt"))); assert.ok(existsSync(u("brand/fonts/OFL.txt"))); }
  assert.match(readFileSync(rad("kiorly-ui.css"), "utf8"), /--font: "Jost", "IBM Plex Sans Arabic"/); assert.doesNotMatch(readFileSync(rad("kiorly-ui.css"), "utf8"), /Plus Jakarta/);
});

test("Passport sign-in in the browser: PKCE S256 with state and nonce; the code is only handed to the product API, never exchanged in the page", () => {
  const js = readFileSync(rad("passport-pkce.js"), "utf8");
  assert.match(js, /code_challenge_method: "S256"/); assert.match(js, /saved\.state !== p\.get\("state"\)/); assert.match(js, /nonce: nonce/);
  assert.doesNotMatch(js, /token_endpoint|client_secret|localStorage/); // no exchange and nothing long-lived in the browser
  for (const u of [rad]) assert.match(readFileSync(u("index.html"), "utf8"), /<script src="passport-pkce\.js"><\/script>/);
});
