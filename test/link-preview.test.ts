import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Link previews of the public pages (sign-in shell and the share / referral / payment links): crawlers run no script and the app keeps the language in the
// browser, so every page carries one honest bilingual preview, the Kiorly share image and the full icon set.
const pub = fileURLToPath(new URL("../apps/web/public", import.meta.url));
for (const f of ["index.html", "shared.html", "referrer.html"]) {
  test(`${f}: preview tags, icons and share image`, () => {
    const html = readFileSync(`${pub}/${f}`, "utf8");
    for (const t of ["og:type", "og:site_name", "og:title", "og:description", "og:locale", "og:locale:alternate", "og:image", "og:image:alt"]) assert.match(html, new RegExp(`property="${t}"`), t);
    for (const t of ["twitter:card", "twitter:title", "twitter:description", "description"]) assert.match(html, new RegExp(`<meta name="${t}"`), t);
    const d = /<meta name="description" content="([^"]*)"/.exec(html)![1]!;
    assert.match(d, /[\u0600-\u06FF]/); assert.ok(d.length <= 200, String(d.length));
    assert.ok(html.includes('rel="icon" href="brand/radiology/favicon.ico"') && html.includes('rel="apple-touch-icon"'), "icon set");
    assert.ok(existsSync(`${pub}/og-image.jpg`) && html.includes('content="og-image.jpg"'), "share image");
    assert.doesNotMatch(html.slice(0, html.indexOf("</head>")), new RegExp(["ki", "orex"].join(""), "i"));
  });
}
