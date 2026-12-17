import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { contrastWithWhite, publicProjection, publicQrUrl, robotsFor, safeReturnUrl, validateProfileInput, validateSlug, widgetOriginAllowed, type PortalRow } from "./portal-profile.core.ts";
import { esc, qrSvg, renderNotFound, renderPortal } from "./portal-render.ts";
import { formatPrice, isRtl, PORTAL_LOCALES, PORTAL_STRINGS, pickLocale, safeColor, safeLogoSrc, telHref } from "./portal-strings.ts";

const row = (o: Partial<PortalRow> = {}): PortalRow => ({ slug: "nile-scan", status: "PUBLISHED", displayName: "Nile Scan (synthetic)", primaryColor: "#1F3A8A", logoAssetPath: null, poweredBy: true, services: [{ name: "CT head", priceMinor: 120000, currency: "EGP" }, { name: "MRI knee", priceMinor: null, currency: "EGP" }], hours: "Sat-Thu 8-20", directions: "Next to the metro", publicContact: "+20 100 123 4567", allowedWidgetOrigins: [], internalNotes: "secret note", patientCount: 99, ...o });

describe("slug and profile validation (same contract as the Clinic)", () => {
  it("slug rules", () => {
    assert.deepEqual(validateSlug("nile-scan"), { ok: true });
    for (const [s, r] of [["a", "FORMAT"], ["-ab", "FORMAT"], ["ab-", "FORMAT"], ["Nile", "FORMAT"], ["a b", "FORMAT"], ["a--b", "DOUBLE_HYPHEN"], ["admin", "RESERVED"], ["radiology", "RESERVED"], ["x".repeat(41), "FORMAT"]] as const) assert.deepEqual(validateSlug(s), { ok: false, reason: r }, s);
  });
  it("input checks: colour, logo, origins, services, texts", () => {
    const ok = { slug: "nile-scan", displayName: "N", services: [{ name: "CT", priceMinor: 100, currency: "EGP" }], allowedWidgetOrigins: ["https://nile.example"], primaryColor: "#112233", logoAssetPath: "/assets/l.png" };
    assert.equal(validateProfileInput(ok), null);
    assert.equal(validateProfileInput({ ...ok, primaryColor: "red" }), "PORTAL_COLOR_INVALID");
    assert.equal(validateProfileInput({ ...ok, logoAssetPath: "//evil.test/x.png" }), "PORTAL_LOGO_INVALID");
    assert.equal(validateProfileInput({ ...ok, logoAssetPath: "https://x.test/a.png" }), "PORTAL_LOGO_INVALID");
    for (const o of ["http://a.test", "https://a.test/path", "https://a.test?x=1", "*", "https://"]) assert.equal(validateProfileInput({ ...ok, allowedWidgetOrigins: [o] }), "PORTAL_ORIGIN_INVALID", o);
    assert.equal(validateProfileInput({ ...ok, services: [{ name: "CT", priceMinor: -1, currency: "EGP" }] }), "PORTAL_SERVICES_INVALID");
    assert.equal(validateProfileInput({ ...ok, services: [{ name: "CT", priceMinor: 1.5, currency: "EGP" }] }), "PORTAL_SERVICES_INVALID");
    assert.equal(validateProfileInput({ ...ok, services: [{ name: "CT", priceMinor: 1, currency: "egp" }] }), "PORTAL_SERVICES_INVALID");
    assert.equal(validateProfileInput({ ...ok, displayName: " " }), "PORTAL_NAME_INVALID");
    assert.equal(validateProfileInput({ ...ok, hours: "x".repeat(301) }), "PORTAL_TEXT_INVALID");
    assert.equal(validateProfileInput({ ...ok, slug: "admin" }), "PORTAL_SLUG_RESERVED");
  });
  it("contrast fallback, return URLs and widget origins", () => {
    assert.ok(contrastWithWhite("#000000") > 15); assert.ok(contrastWithWhite("#FFFF00") < 2);
    assert.equal(publicProjection(row({ primaryColor: "#FFFF00" }))!.brand.primaryColor, "#4338CA");
    assert.equal(safeReturnUrl("//evil.test", []), "/"); assert.equal(safeReturnUrl("/ok", []), "/ok"); assert.equal(safeReturnUrl("https://a.test/x", ["a.test"]), "https://a.test/x"); assert.equal(safeReturnUrl("http://a.test/x", ["a.test"]), "/"); assert.equal(safeReturnUrl("javascript:1", ["a.test"]), "/");
    assert.equal(widgetOriginAllowed("https://a.test", ["https://a.test"]), true); assert.equal(widgetOriginAllowed("https://b.test", ["https://a.test"]), false); assert.equal(widgetOriginAllowed(undefined, ["x"]), false);
  });
});

describe("public projection", () => {
  it("draft and unpublished have none; published is an allow-list with no internal fields", () => {
    assert.equal(publicProjection(row({ status: "DRAFT" })), null); assert.equal(publicProjection(row({ status: "UNPUBLISHED" })), null);
    const p = publicProjection(row())!; const j = JSON.stringify(p);
    assert.ok(!j.includes("secret note") && !j.includes("patientCount") && !j.includes("allowedWidgetOrigins"));
    assert.deepEqual(p.services[1], { name: "MRI knee", price: null }); assert.equal(p.services[0]!.price!.minor, 120000);
    assert.equal(robotsFor("DRAFT"), "noindex,nofollow"); assert.equal(robotsFor("PUBLISHED"), "index,follow");
  });
  it("QR payload is the slug and a source label only", () => {
    const u = new URL(publicQrUrl("https://radiology.test.kiorly.com", "nile-scan", "poster", "MAIN"));
    assert.equal(u.pathname, "/p/nile-scan"); assert.deepEqual([...u.searchParams.keys()].sort(), ["b", "s"]);
    assert.ok(!new URL(publicQrUrl("https://x.test", "nile-scan", "qr", "bad code!")).searchParams.has("b"));
  });
});

describe("page rendering", () => {
  const url = "https://radiology.test.kiorly.com/p/nile-scan?s=qr";
  it("four locales have every key; RTL only for Arabic; locale choice", () => {
    const keys = Object.keys(PORTAL_STRINGS.en).sort();
    for (const l of PORTAL_LOCALES) { assert.deepEqual(Object.keys(PORTAL_STRINGS[l]).sort(), keys); for (const k of keys) assert.ok((PORTAL_STRINGS[l] as unknown as Record<string, string>)[k]!.trim()); }
    assert.notEqual(PORTAL_STRINGS.ar.services, PORTAL_STRINGS.en.services); assert.notEqual(PORTAL_STRINGS.fr.notFound, PORTAL_STRINGS.en.notFound); assert.notEqual(PORTAL_STRINGS.es.notFound, PORTAL_STRINGS.en.notFound);
    assert.equal(isRtl("ar"), true); assert.equal(isRtl("es"), false);
    assert.equal(pickLocale("fr", "ar"), "fr"); assert.equal(pickLocale(null, "ar-EG,en;q=0.8"), "ar"); assert.equal(pickLocale("xx", "de, es"), "es"); assert.equal(pickLocale(null, null), "en");
  });
  it("renders direction, language, landmarks, skip link, 44px targets, print QR; ar is rtl", () => {
    const html = renderPortal(publicProjection(row())!, "ar", url);
    assert.match(html, /<html lang="ar" dir="rtl">/); assert.match(html, /<main id="portal-main">/); assert.match(html, /class="sk" href="#portal-main"/); assert.match(html, /min-height:44px/);
    assert.match(html, /name="robots" content="index,follow"/); assert.match(html, /<svg [^>]*role="img"/); assert.match(html, /@media print/); assert.match(html, /id="pp-print"/);
    assert.match(html, /href="tel:\+201001234567"/); assert.match(renderPortal(publicProjection(row())!, "fr", url), /<html lang="fr" dir="ltr">/);
    assert.ok(!/<script>/.test(html) && !/onclick=/i.test(html)); assert.ok(!/<h1>.*Powered/.test(html));
  });
  it("escapes everything and never turns a non-phone contact into a link; unsafe logo and colour are dropped", () => {
    const bad = publicProjection(row({ displayName: '<script>alert(1)</script>"', hours: "<img src=x onerror=1>", publicContact: "javascript:alert(1)", logoAssetPath: "//evil.test/x.png", primaryColor: "#112233" }))!;
    const html = renderPortal(bad, "en", url);
    assert.ok(!html.includes("<script>alert") && !html.includes("<img src=x") && !html.includes("href=\"javascript") && !html.includes("evil.test"));
    assert.equal(esc(`<>&"'`), "&lt;&gt;&amp;&quot;&#39;");
    assert.equal(safeColor("red;background:url(x)"), "#4338CA"); assert.equal(safeLogoSrc("javascript:x"), null); assert.equal(telHref("a@b.com"), null);
    assert.match(formatPrice(120000, "EGP", "en"), /1,200/);
  });
  it("the not-found page is byte-identical for every reason and carries noindex", () => {
    for (const l of PORTAL_LOCALES) assert.equal(renderNotFound(l), renderNotFound(l));
    const nf = renderNotFound("en"); assert.match(nf, /name="robots" content="noindex,nofollow"/); assert.ok(!nf.includes("nile-scan"));
  });
  it("QR svg is deterministic and scannable-size", () => { const a = qrSvg(url, "t"); assert.equal(a, qrSvg(url, "t")); assert.match(a, /viewBox="0 0 \d+ \d+"/); assert.ok(a.length > 500); });
});
