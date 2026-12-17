// PASSPORT_SCALE_01 ps-09 (section 08): the branded public centre page on an isolated database, through the real HTTP server.
// Synthetic data only. Flag radiology.passport_portal_v1 is launch-locked: only a Kiorly administrator switches it on, with gate evidence.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

const FLAG = "radiology.passport_portal_v1";
let w: World, srv: Server, base: string, A: Site, B: Site;
before(async () => {
  w = await createWorld();
  srv = buildServer(w.app, w.tokens, {});
  await new Promise<void>((r) => srv.listen(0, r)); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  A = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ppa" });
  B = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ppb" });
});
after(async () => { await new Promise((r) => srv.close(r)); await w.close(); });

const page = async (slug: string, q = "", headers: Record<string, string> = {}) => { const r = await fetch(`${base}/p/${slug}${q}`, { headers }); return { status: r.status, headers: r.headers, text: await r.text() }; };
const setFlag = (s: Site, on: boolean) => w.app.setConfig(who.kiorly(s.orgId), "flags", on ? { enabled: ["radiology.enabled", FLAG], gateEvidence: { "radiology.enabled": "TEST-GATE-1", [FLAG]: "TEST-PS09-SYNTHETIC" } } : { enabled: ["radiology.enabled"], gateEvidence: { "radiology.enabled": "TEST-GATE-1" } }, on ? "synthetic test provider: portal on" : "portal off");
const profile = (slug: string, o: Record<string, unknown> = {}) => ({ slug, displayName: "Nile Scan Imaging (synthetic)", primaryColor: "#1F3A8A", hours: "Sat-Thu 08:00-20:00", directions: "Second floor, next to the metro", publicContact: "+20 100 000 0000", services: [{ name: "CT head", priceMinor: 120000, currency: "EGP" }, { name: "Abdominal ultrasound", priceMinor: null, currency: "EGP" }], allowedWidgetOrigins: ["https://partner.example"], ...o });

test("flag OFF (the default): staff calls refused, the public page is the same 404 as an unknown slug", async () => {
  await rejectsCode(w.app.upsertPortal(who.admin(A.orgId), profile("nile-scan")), "FEATURE_DISABLED");
  await rejectsCode(w.app.getPortal(who.admin(A.orgId)), "FEATURE_DISABLED");
  const unknown = await page("never-existed"), off = await page("nile-scan");
  assert.equal(off.status, 404); assert.equal(off.text, unknown.text); assert.equal(off.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(await w.db.system((c) => c.query("select 1 from passport_portal_profiles")).then((r) => r.rowCount), 0);
});

test("only a Kiorly administrator switches the launch-locked flag on, and it needs gate evidence", async () => {
  await rejectsCode(w.app.setConfig(who.admin(A.orgId), "flags", { enabled: ["radiology.enabled", FLAG], gateEvidence: { "radiology.enabled": "x", [FLAG]: "x" } }, "centre tries"), "FORBIDDEN");
  await rejectsCode(w.app.setConfig(who.kiorly(A.orgId), "flags", { enabled: ["radiology.enabled", FLAG], gateEvidence: { "radiology.enabled": "x" } }, "no evidence"), "LAUNCH_LOCKED_NEEDS_GATE_EVIDENCE");
  assert.equal((await w.app.features(who.admin(A.orgId))).flags[FLAG], false);
  await setFlag(A, true); await setFlag(B, true);
  assert.equal((await w.app.features(who.admin(A.orgId))).flags[FLAG], true);
});

test("DRAFT by default: created unpublished, invisible and not indexable; validation refuses bad slugs, colours, origins", async () => {
  const adm = who.admin(A.orgId);
  await rejectsCode(w.app.upsertPortal(who.reception(A.orgId), profile("nile-scan")), "FORBIDDEN");
  for (const bad of [profile("Admin"), profile("a--b"), profile("x"), profile("nile-scan", { primaryColor: "javascript:1" }), profile("nile-scan", { allowedWidgetOrigins: ["http://a.test"] }), profile("nile-scan", { logoAssetPath: "//evil.test/a.png" })]) await rejectsCode(w.app.upsertPortal(adm, bad), "INVALID_INPUT");
  const d = await w.app.upsertPortal(adm, profile("Nile-Scan"));
  assert.equal(d.status, "DRAFT"); assert.equal(d.slug, "nile-scan"); assert.equal(d.publishedAt, null);
  const unknown = await page("never-existed"), draft = await page("nile-scan");
  assert.equal(draft.status, 404); assert.equal(draft.text, unknown.text); assert.equal(draft.headers.get("cache-control"), "no-store");
  assert.equal((await fetch(`${base}/v1/public/portal/nile-scan`)).status, 404);
  await rejectsCode(w.app.setPortalStatus(who.reception(A.orgId), "PUBLISHED"), "FORBIDDEN");
  await w.app.upsertPortal(adm, profile("nile-scan", { services: [] }));
  await rejectsCode(w.app.setPortalStatus(adm, "PUBLISHED"), "INVALID_INPUT"); // not ready: no public service
  await w.app.upsertPortal(adm, profile("nile-scan"));
});

test("slug has one owner; tenants cannot see each other's profile", async () => {
  await rejectsCode(w.app.upsertPortal(who.admin(B.orgId), profile("nile-scan", { displayName: "Other centre" })), "DUPLICATE");
  assert.equal(await w.app.getPortal(who.admin(B.orgId)), null);
  const own = await w.app.upsertPortal(who.admin(B.orgId), profile("cairo-imaging", { displayName: "Cairo Imaging (synthetic)" }));
  assert.equal(own.status, "DRAFT");
  const seen = await w.db.tenant(B.orgId, (c) => c.query("select slug from passport_portal_profiles")); // row level security: only its own
  assert.deepEqual(seen.rows.map((r) => r.slug), ["cairo-imaging"]);
});

test("PUBLISHED: the public page shows brand, services with prices, hours, directions, contact, print QR; no person data; indexable", async () => {
  const pub = await w.app.setPortalStatus(who.admin(A.orgId), "PUBLISHED"); assert.equal(pub.status, "PUBLISHED"); assert.ok(pub.publishedAt);
  const r = await page("nile-scan", "?s=qr", { host: "radiology.test.kiorly.com", "x-forwarded-proto": "https" });
  assert.equal(r.status, 200);
  for (const t of ["Nile Scan Imaging (synthetic)", "CT head", "Abdominal ultrasound", "Price on request", "Sat-Thu 08:00-20:00", "next to the metro", 'href="tel:+201000000000"', "<svg", 'content="index,follow"', "Powered by Kiorly", "#1F3A8A"]) assert.ok(r.text.includes(t), t);
  assert.match(r.text, /1,200/);
  assert.equal(r.headers.get("x-robots-tag"), "index, follow"); assert.match(r.headers.get("content-security-policy")!, /frame-ancestors https:\/\/partner\.example/); assert.match(r.headers.get("content-security-policy")!, /script-src 'self'/);
  assert.ok(!/Synthetic Patient|1990-01-01/.test(r.text)); assert.ok(!r.text.includes(A.patientKey));
  const j = await (await fetch(`${base}/v1/public/portal/nile-scan`)).json() as any;
  assert.deepEqual(Object.keys(j).sort(), ["brand", "contact", "directions", "displayName", "hours", "services", "slug"]);
  assert.ok(!JSON.stringify(j).includes(A.orgId)); assert.ok(!JSON.stringify(j).includes("partner.example"));
  assert.equal((await fetch(`${base}/app/portal-print.js`)).status, 200);
});

test("four languages with direction; unknown language falls back to English; a hostile slug is the same 404", async () => {
  const ar = await page("nile-scan", "?lang=ar"), fr = await page("nile-scan", "?lang=fr"), es = await page("nile-scan", "", { "accept-language": "es-ES,es;q=0.9" }), en = await page("nile-scan", "?lang=zz");
  assert.match(ar.text, /<html lang="ar" dir="rtl">/); assert.match(ar.text, /الخدمات/); assert.match(fr.text, /<html lang="fr" dir="ltr">/); assert.match(fr.text, /Horaires/); assert.match(es.text, /lang="es"/); assert.match(en.text, /Opening hours/);
  const unknown = await page("never-existed"), hostile = await page("%3Cscript%3E"), enc = await page("%E0%A4%A");
  assert.equal(hostile.status, 404); assert.equal(hostile.text, unknown.text); assert.equal(enc.text, unknown.text);
});

test("unpublish and flag OFF both return to the identical 404 (nothing leaks); republishing restores the page", async () => {
  const unknown = await page("never-existed");
  await w.app.setPortalStatus(who.admin(A.orgId), "UNPUBLISHED");
  const un = await page("nile-scan"); assert.equal(un.status, 404); assert.equal(un.text, unknown.text);
  await w.app.setPortalStatus(who.admin(A.orgId), "PUBLISHED"); assert.equal((await page("nile-scan")).status, 200);
  await setFlag(A, false);
  const off = await page("nile-scan"); assert.equal(off.status, 404); assert.equal(off.text, unknown.text); assert.equal(off.headers.get("x-robots-tag"), unknown.headers.get("x-robots-tag")); assert.equal((await fetch(`${base}/v1/public/portal/nile-scan`)).status, 404);
  await rejectsCode(w.app.getPortal(who.admin(A.orgId)), "FEATURE_DISABLED");
  await setFlag(A, true); assert.equal((await page("nile-scan")).status, 200);
});

test("the migration is additive and the staff routes need a token", async () => {
  assert.equal((await fetch(`${base}/v1/passport-portal`)).status, 401);
  const t = w.tokens.sign(who.admin(A.orgId), 600);
  const got = await fetch(`${base}/v1/passport-portal`, { headers: { authorization: `Bearer ${t}` } }); assert.equal(got.status, 200); assert.equal(((await got.json()) as any).status, "PUBLISHED");
  const cols = (await w.db.system((c) => c.query("select column_name from information_schema.columns where table_name='passport_portal_profiles'"))).rows.map((r) => r.column_name);
  assert.ok(!cols.some((c) => /patient|phone|email|national/.test(c)));
});
