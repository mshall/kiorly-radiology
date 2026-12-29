import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { createServer as net } from "node:net";
import type { AddressInfo } from "node:net";
import { createWorld, buildSite, who, slot, draftFlow, openTab, chooseTheme } from "./helpers.ts";
import type { World } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

/**
 * Real browser pass over the Schedule and Radiologist tabs: day grid, empty day, report layouts, strict CSP honoured (no violations), then axe-core (WCAG 2.1 A/AA + best practice) in light, dark, English, Arabic (RTL) and a 375px phone viewport.
 * Skipped when Playwright, a browser or axe-core is not installed (set KX_REQUIRE_BROWSER=1 to make that a failure).
 */
const here = new URL(".", import.meta.url).pathname;
const req = createRequire(here);
const find = (c: string[]) => c.find((p) => existsSync(p));
const AXE = find([process.env.AXE_CORE_PATH ?? "", `${here}../../../node_modules/axe-core/axe.min.js`, `${here}../../../../kiorly-lab/node_modules/axe-core/axe.min.js`, `${here}../../../../kiorly-marketplace/node_modules/axe-core/axe.min.js`].filter(Boolean));
let pw: any = null; try { pw = req("playwright"); } catch { try { pw = req(`${here}../../../../node_modules/playwright`); } catch { /* not installed */ } }
let w: World; let server: ReturnType<typeof buildServer>; let base = ""; let browser: any; let ok = false;
before(async () => {
  if (!pw || !AXE) { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  try { browser = await pw.chromium.launch(); } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("no browser"); return; }
  const free = await new Promise<number>((r) => { const s = net().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
  base = `http://127.0.0.1:${free}`; w = await createWorld(); server = buildServer(w.app, w.tokens);
  await new Promise<void>((r) => server.listen(free, "127.0.0.1", r)); ok = true;
});
after(async () => { await browser?.close(); server?.close(); await w?.close(); });

async function seeded() {
  const s = await buildSite(w, { structure: "INTEGRATED_DEPARTMENT", connected: false, label: "sch" });
  await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US"], "country policy (synthetic)");
  for (const hh of ["08", "09"]) { const t = slot(hh); await w.app.createBooking(who.reception(s.orgId), { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...t, bookingId: `${s.orgId}-ui-${hh}` }); }
  const d = await draftFlow(w, s, "12");
  return { s, d, token: w.tokens.sign(who.admin(s.orgId), 3600), radToken: w.tokens.sign(who.radiologist(s.orgId), 3600) };
}

test("Schedule tab and report layouts through the browser: day grid, empty day, layout headings, language switch, no CSP violation", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const { radToken: token } = await seeded();
  const context = await browser.newContext(); const page = await context.newPage(); const problems: string[] = [];
  page.on("console", (m: any) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) problems.push(m.text()); });
  page.on("pageerror", (e: Error) => problems.push(e.message));
  await page.addInitScript((t: string) => { try { sessionStorage.setItem("rm_token", t); } catch { /* */ } }, token);
  await page.goto(`${base}/app/`); await openTab(page, "schedule");
  await page.fill("#schedform [name=date]", "2027-01-11"); await page.click('#schedform button[type=submit]');
  await page.waitForSelector("#schedout table tbody tr");
  assert.equal(await page.locator("#schedout table tbody tr").count(), 3, "two ultrasound bookings and the CT booking of the seeded draft");
  assert.ok(!(await page.textContent("#schedout")).includes("pat_"), "no patient identifier shown");
  await page.click("#lang"); assert.equal(await page.getAttribute("html", "dir"), "rtl"); assert.match(await page.textContent("#schedout"), /نوع الفحص/); await page.click("#lang");
  await page.fill("#schedform [name=date]", "2027-01-12"); await page.click('#schedform button[type=submit]');
  await page.waitForFunction(() => /No bookings/.test(document.querySelector("#schedstatus")?.textContent ?? "")); assert.equal(await page.locator("#schedout table").count(), 0);
  await openTab(page, "rad"); await page.click("#radlist .item"); await page.waitForSelector("#radeditor:not([hidden])"); await page.selectOption("#tplselect", "tplGeneral");
  const text = await page.inputValue("#rad [name=content]"); assert.match(text, /Technique:[\s\S]*Findings:[\s\S]*Impression:/); assert.ok(!/normal|no abnormal|unremarkable/i.test(text), "layouts carry no findings");
  assert.deepEqual(problems, []); await context.close();
});

for (const [name, opts] of [["light English", { colorScheme: "light", ar: false }], ["dark English", { colorScheme: "dark", ar: false }], ["light Arabic RTL", { colorScheme: "light", ar: true }], ["dark Arabic RTL", { colorScheme: "dark", ar: true }], ["phone 375px", { colorScheme: "light", ar: false, phone: true }]] as const) {
  test(`axe (WCAG 2.1 A/AA + best practice), Schedule and Radiologist tabs: ${name}`, async (ctx) => {
    if (!ok) return ctx.skip("browser tooling not available");
    const { token } = await seeded();
    const context = await browser.newContext({ bypassCSP: true, colorScheme: opts.colorScheme, viewport: "phone" in opts ? { width: 375, height: 812 } : { width: 1100, height: 900 } }); await chooseTheme(context, opts.colorScheme); const page = await context.newPage();
    await page.addInitScript((t: string) => { try { sessionStorage.setItem("rm_token", t); } catch { /* */ } }, token);
    await page.goto(`${base}/app/`); if (opts.ar) await page.click("#lang");
    await page.addScriptTag({ content: readFileSync(AXE!, "utf8") });
    for (const tab of ["schedule", "rad"]) {
      await openTab(page, tab);
      if (tab === "schedule") { await page.fill("#schedform [name=date]", "2027-01-11"); await page.click('#schedform button[type=submit]'); await page.waitForSelector("#schedout table tbody tr"); }
      const res = await page.evaluate(async () => (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } }));
      assert.deepEqual(res.violations.map((v: any) => `${tab}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")).join(" | ")}`), []);
    }
    if (opts.ar) assert.equal(await page.getAttribute("html", "dir"), "rtl");
    if ("phone" in opts) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal scroll on a phone");
    await context.close();
  });
}
