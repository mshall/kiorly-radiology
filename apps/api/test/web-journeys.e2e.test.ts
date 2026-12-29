// UI/UX journey audit (3 Dec 2026): every Radiology workspace and its key states, in English and Arabic (RTL), light and dark, desktop and a 375 px phone,
// checked by axe at WCAG 2.2 AA plus best practice (zero serious or critical findings), no horizontal scroll on the phone, a visible focus ring, and, with
// KX_UI_SHOTS=<folder>, a screenshot of each screen. Journeys: referral intake and bookings, patients, schedule, technician worklist, reporting and sign-off,
// release, critical findings, billing, configuration (with the facility licence evidence), integrations (PACS), and the public report pages.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { createServer as net } from "node:net";
import type { AddressInfo } from "node:net";
import { createWorld, buildSite, who, slot, draftFlow, fullFlow, openTab, chooseTheme } from "./helpers.ts";
import { manualIdentity } from "../src/production-adapters.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

const here = new URL(".", import.meta.url).pathname; const req = createRequire(here);
const find = (c: string[]) => c.find((p) => existsSync(p));
const AXE = find([process.env.AXE_CORE_PATH ?? "", `${here}../../../node_modules/axe-core/axe.min.js`, `${here}../../../../kiorly-marketplace/node_modules/axe-core/axe.min.js`].filter(Boolean));
let pw: any = null; try { pw = req("playwright"); } catch { try { pw = req(`${here}../../../../node_modules/playwright`); } catch { /* */ } }
const SHOTS = process.env.KX_UI_SHOTS; if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];
let w: World; let server: ReturnType<typeof buildServer>; let base = ""; let browser: any; let ok = false; let S: Site; let E: Site; let tokenFull = ""; let tokenEmpty = "";

before(async () => {
  if (!pw || !AXE) { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  try { browser = await pw.chromium.launch(); } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("no browser"); return; }
  const free = await new Promise<number>((r) => { const s = net().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
  base = `http://127.0.0.1:${free}`;
  w = await createWorld(() => ({ publicBaseUrl: base, patients: { async confirmIdentity(k: string, proof: unknown) { return proof === `ok:${k}` || manualIdentity.confirmIdentity(k, proof); }, async findDuplicates() { return []; } } }));
  server = buildServer(w.app, w.tokens); await new Promise<void>((r) => server.listen(free, "127.0.0.1", r));
  // a centre with something in every workspace
  S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "ux" }); await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US"], "walk-in");
  await w.app.createTemplate(who.admin(S.orgId), { modality: "CT", nameEn: "CT head", language: "en", findings: "x", impression: "y" });
  const recep = who.reception(S.orgId); const bk = await w.app.createBooking(recep, { serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, ...slot("09") }); await w.app.bookingEvent(recep, bk.bookingId, "confirm", `c:${bk.bookingId}`);
  await fullFlow(w, S, { hh: "10", until: "acquired" });
  const d = await draftFlow(w, S, "12"); await w.app.raiseCritical(d.rad, d.reportId, { description: "synthetic critical", responsibleClinicianId: "rad-1", channels: ["PUSH", "SMS"], chain: [{ level: 1, recipientUserId: "rad-1", ackWithinMinutes: 15 }] });
  const f = await fullFlow(w, S, { hh: "14" }); await w.app.releaseReport(f.rad, f.reportId);
  const adm = who.admin(S.orgId); const full = (o: string) => ({ ...who.admin(o), userId: "rad-1", permissions: [...new Set([...adm.permissions, ...recep.permissions, ...who.radiologist(o).permissions, ...who.tech(o).permissions])], clinicalRole: "RADIOLOGIST" as const, credentialStatus: "VERIFIED" as const, licenceExpiresAt: "2030-01-01T00:00:00.000Z" });
  tokenFull = w.tokens.sign(full(S.orgId), 3600);
  // a brand-new centre: every workspace in its empty state
  E = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "uxempty" }); tokenEmpty = w.tokens.sign(full(E.orgId), 3600);
  ok = true;
});
after(async () => { await browser?.close(); server?.close(); await w?.close(); });

async function open(token: string, o: { scheme?: string; ar?: boolean; phone?: boolean } = {}) {
  const context = await browser.newContext({ bypassCSP: true, colorScheme: o.scheme ?? "light", viewport: o.phone ? { width: 375, height: 812 } : { width: 1366, height: 900 } }); await chooseTheme(context, o.scheme ?? "light");
  const page = await context.newPage(); const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
  await page.addInitScript((t: string) => { try { sessionStorage.setItem("rm_token", t); } catch { /* */ } }, token);
  await page.goto(`${base}/app/`); if (o.ar) await page.click("#lang");
  await page.addScriptTag({ content: readFileSync(AXE!, "utf8") });
  return { context, page, errors };
}
async function check(page: any, label: string, found: string[]) {
  await page.waitForTimeout(150);
  const res = await page.evaluate(async (tags: string[]) => (window as any).axe.run(document, { runOnly: { type: "tag", values: tags } }), TAGS);
  for (const v of res.violations) if (["serious", "critical"].includes(v.impact)) found.push(`${label}: ${v.id} (${v.impact}) ${v.nodes.slice(0, 2).map((n: any) => n.target.join(" ")).join(" | ")}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label.replace(/[^a-z0-9]+/gi, "-")}.png`, fullPage: true });
}
const TABS = ["overview", "reception", "patients", "schedule", "tech", "rad", "critical", "billing", "ops", "admin", "integrations"];
async function walk(page: any, tag: string, found: string[], populated: boolean) {
  for (const tab of TABS) {
    await openTab(page, tab);
    if (populated && tab === "reception") { await page.fill("#bkdate", "2027-01-11"); await page.dispatchEvent("#bkdate", "change"); await page.waitForSelector(".bk"); }
    if (populated && tab === "rad") await page.waitForSelector("#radlist .item");
    if (populated && tab === "critical") await page.waitForSelector("#critlist .item");
    await check(page, `${tag}-${tab}`, found);
    if (populated && tab === "reception") { await page.click(".bk"); await page.waitForSelector("#bkdetail:not([hidden])"); await check(page, `${tag}-booking-detail`, found); await page.click("#bknew"); await page.waitForSelector("#bkdialog[open]"); await check(page, `${tag}-new-booking-dialog`, found); await page.keyboard.press("Escape"); }
    if (populated && tab === "rad") { await page.click("#radlist .item"); await page.waitForSelector("#radeditor:not([hidden])"); await check(page, `${tag}-report-editor`, found); }
  }
}
const VARIANTS = [["en-light", {}], ["en-dark", { scheme: "dark" }], ["ar-light", { ar: true }], ["ar-dark", { ar: true, scheme: "dark" }], ["phone-en", { phone: true }], ["phone-ar", { phone: true, ar: true }]] as const;

for (const [tag, o] of VARIANTS) {
  test(`journeys, ${tag}: every workspace with data, booking detail, new-booking dialog and the report editor pass axe WCAG 2.2 AA (no serious or critical)`, async (ctx) => {
    if (!ok) return ctx.skip("browser tooling not available");
    const { context, page, errors } = await open(tokenFull, o); const found: string[] = [];
    try {
      await walk(page, tag, found, true);
      if ("phone" in o) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal scroll on a phone");
      if ("ar" in o) assert.equal(await page.getAttribute("html", "dir"), "rtl");
      assert.deepEqual(found, []); assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test("empty states: a new centre shows guidance (not blank panels) in every workspace, in English and Arabic, and passes axe", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  for (const [tag, o] of [["empty-en", {}], ["empty-ar", { ar: true }]] as const) {
    const { context, page, errors } = await open(tokenEmpty, o); const found: string[] = [];
    try {
      await walk(page, tag, found, false);
      for (const [tab, sel] of [["reception", "#bkcal"], ["rad", "#radlist"], ["critical", "#critlist"], ["tech", "#techlist"], ["billing", "#billlist"]] as const) {
        await openTab(page, tab); await page.waitForTimeout(250);
        const text = (await page.locator(`#${tab} .empty`).first().textContent().catch(() => "")) ?? "";
        assert.ok(text.trim().length > 10, `${tag} ${tab}: an empty state with guidance (${sel})`);
      }
      assert.deepEqual(found, []); assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});

test("keyboard: every workspace tab is reachable with the arrow keys and the focused control shows a visible focus ring", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const { context, page } = await open(tokenFull);
  try {
    await page.focus('[data-tab="overview"]');
    for (let i = 1; i < TABS.length; i++) { await page.keyboard.press("ArrowDown"); assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.tab), TABS[i]); }
    const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement as Element); return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2; });
    assert.ok(ring, "a 2px or wider focus outline");
  } finally { await context.close(); }
});

test("public report pages (verify, shared) pass axe WCAG 2.2 AA in English and Arabic, light and dark, desktop and phone", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const found: string[] = [];
  for (const locale of ["en-GB", "ar-EG"]) for (const scheme of ["light", "dark"]) for (const phone of [false, true]) {
    const context = await browser.newContext({ bypassCSP: true, locale, colorScheme: scheme, viewport: phone ? { width: 375, height: 812 } : { width: 1366, height: 900 } }); await chooseTheme(context, scheme); const page = await context.newPage();
    for (const path of ["verify.html?code=AAAA-AAAA-AAAA", "shared.html"]) {
      await page.goto(`${base}/app/${path}`); await page.waitForTimeout(250); await page.addScriptTag({ content: readFileSync(AXE!, "utf8") });
      await check(page, `public-${path.split(".")[0]}-${locale}-${scheme}${phone ? "-phone" : ""}`, found);
    }
    await context.close();
  }
  assert.deepEqual(found, []);
});
