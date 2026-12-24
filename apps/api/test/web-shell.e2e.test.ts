import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer as net } from "node:net";
import type { AddressInfo } from "node:net";
import { createWorld, buildSite, who, openTab } from "./helpers.ts";
import type { World } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

/** The shared shell (collapsible sidebar, screen search) in a real browser under the app's strict CSP. Skipped without a browser (KX_REQUIRE_BROWSER=1 fails instead). */
const req = createRequire(import.meta.url);
let pw: any = null; try { pw = req("playwright"); } catch { /* not installed */ }
let w: World; let server: ReturnType<typeof buildServer>; let base = ""; let browser: any; let ok = false;

before(async () => {
  try { browser = await pw.chromium.launch(); } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  const free = await new Promise<number>((r) => { const s = net().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
  base = `http://127.0.0.1:${free}`; w = await createWorld(() => ({}));
  server = buildServer(w.app, w.tokens); await new Promise<void>((r) => server.listen(free, "127.0.0.1", r)); ok = true;
});
after(async () => { await browser?.close(); server?.close(); await w?.close(); });

test("sidebar collapses and remembers; screen search opens only what the sidebar shows", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "shell" });
  const token = w.tokens.sign(who.admin(s.orgId), 3600);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } }); const page = await context.newPage(); const problems: string[] = [];
  page.on("console", (m: any) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) problems.push(m.text()); });
  page.on("pageerror", (e: Error) => problems.push(e.message));
  await page.addInitScript((t: string) => { try { sessionStorage.setItem("rm_token", t); } catch { /* */ } }, token);
  await page.goto(`${base}/app/`); await openTab(page, "overview");
  const width = () => page.locator("#sidenav").evaluate((n: HTMLElement) => Math.round(n.getBoundingClientRect().width));
  assert.ok((await width()) > 200, "names are visible by default on a wide screen (W234-F18)");
  const names = await page.locator("#sidenav [data-tab]:not([hidden]) > span").evaluateAll((els: HTMLElement[]) => els.map((e) => { const b = e.getBoundingClientRect(); return b.width > 1 && b.height > 1; }));
  assert.ok(names.length >= 3 && names.every(Boolean), "every visible workspace shows its name, no hover needed");
  if (process.env.SHELL_SHOTS_DIR) await page.screenshot({ path: `${process.env.SHELL_SHOTS_DIR}/radiology-rail.png` });
  await page.click(".kx-rail-toggle"); assert.ok((await width()) < 90, "a person can still collapse it");
  assert.equal(await page.getAttribute("#sidenav [data-tab=overview]", "title"), "Overview", "an icon-only item names itself");
  await page.reload(); await openTab(page, "overview"); assert.ok((await width()) < 90, "the choice survives a reload");
  await page.click(".kx-rail-toggle"); assert.ok((await width()) > 200);
  await page.keyboard.press("Control+k"); await page.waitForSelector(".kx-palette[open]");
  const offered = await page.locator(".kx-palette li").allTextContents();
  const hidden = await page.locator("#sidenav [data-tab][hidden]").allTextContents();
  for (const h of hidden) assert.ok(!offered.includes(h.trim()), `hidden screen offered: ${h}`);
  await page.fill(".kx-palette input", "patients"); if (process.env.SHELL_SHOTS_DIR) await page.screenshot({ path: `${process.env.SHELL_SHOTS_DIR}/radiology-search.png` });
  await page.keyboard.press("Enter");
  assert.equal(await page.getAttribute("#sidenav [data-tab=patients]", "aria-selected"), "true");
  assert.deepEqual(problems, []);
});

test("below 1024 px the rail starts collapsed and an explicit choice always wins (W234-F18)", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "shell2" });
  const token = w.tokens.sign(who.admin(s.orgId), 3600);
  const context = await browser.newContext({ viewport: { width: 1000, height: 800 } }); const page = await context.newPage();
  await page.addInitScript((t: string) => { try { sessionStorage.setItem("rm_token", t); } catch { /* */ } }, token);
  await page.goto(`${base}/app/`); await openTab(page, "overview");
  const width = () => page.locator("#sidenav").evaluate((n: HTMLElement) => Math.round(n.getBoundingClientRect().width));
  assert.ok((await width()) < 90, "collapsed on a narrower desktop window with no stored choice");
  await page.click(".kx-rail-toggle"); assert.ok((await width()) > 200);
  await context.close();
});
