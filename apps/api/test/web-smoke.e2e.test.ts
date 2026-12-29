import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { createServer as net } from "node:net";
import type { AddressInfo } from "node:net";
import { createWorld, buildSite, who, openTab, chooseTheme } from "./helpers.ts";
import type { World } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

/**
 * Browser smoke over the staff web as shipped (W234-F05): boot under the strict CSP with no failed request, then axe (WCAG 2.2 AA + best practice) on the sign-in page
 * and four workspaces, in English and Arabic (RTL). Strict CSP is NOT bypassed (axe is injected through the debugger protocol). Skipped without Playwright, a browser or axe-core
 * (KX_REQUIRE_BROWSER=1 makes that a failure, as in CI). The nginx image layout is covered by test/web-image-static.test.ts.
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
  base = `http://127.0.0.1:${free}`; w = await createWorld(() => ({}));
  server = buildServer(w.app, w.tokens); await new Promise<void>((r) => server.listen(free, "127.0.0.1", r)); ok = true;
});
after(async () => { await browser?.close(); server?.close(); await w?.close(); });

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];
const axe = async (page: any, where: string) => {
  await page.evaluate(readFileSync(AXE!, "utf8")); // through the debugger protocol: the page keeps its strict CSP
  const res = await page.evaluate(async (tags: string[]) => (await (window as any).axe.run(document, { runOnly: { type: "tag", values: tags } })).violations, AXE_TAGS);
  return res.map((v: any) => `${where}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")).join(" | ")}`);
};
const watch = (page: any) => {
  const problems: string[] = [];
  // "Failed to load resource" console lines carry no URL; failed static assets are caught by the response handler below, and an API 401/403 on a probe is expected here.
  page.on("console", (m: any) => { if ((m.type() === "error" && !/Failed to load resource/.test(m.text())) || /Content Security Policy/i.test(m.text())) problems.push(m.text()); });
  page.on("pageerror", (e: Error) => problems.push(e.message));
  page.on("response", (r: any) => { if (r.status() >= 400 && /\.(js|css|svg|woff2?)(\?|$)/.test(r.url())) problems.push(`${r.status()} ${r.url()}`); });
  page.on("requestfailed", (r: any) => problems.push(`failed ${r.url()}`));
  return problems;
};

for (const lang of ["en", "ar"] as const) {
  test(`sign-in page boots and is axe-clean (WCAG 2.2 AA), ${lang}`, async (ctx) => {
    if (!ok) return ctx.skip("browser tooling not available");
    const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, colorScheme: "light" }); await chooseTheme(context, "light");
    const page = await context.newPage(); const problems = watch(page);
    await page.goto(`${base}/app/`); await page.waitForSelector("#login:not([hidden])");
    if (lang === "ar") { await page.click("#loginlang"); assert.equal(await page.getAttribute("html", "dir"), "rtl"); }
    assert.deepEqual(await axe(page, `sign-in ${lang}`), []); assert.deepEqual(problems, []);
    await context.close();
  });

  test(`workspaces overview, reception, patients, rad (reporting) boot and are axe-clean (WCAG 2.2 AA), ${lang}`, async (ctx) => {
    if (!ok) return ctx.skip("browser tooling not available");
    const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: `smoke-${lang}` });
    const token = w.tokens.sign(who.admin(s.orgId), 3600);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "light" }); await chooseTheme(context, "light");
    const page = await context.newPage(); const problems = watch(page);
    await page.addInitScript((t: string) => { try { sessionStorage.setItem("rm_token", t); } catch { /* */ } }, token);
    await page.goto(`${base}/app/`); await openTab(page, "overview");
    if (lang === "ar") { await page.click("#lang"); assert.equal(await page.getAttribute("html", "dir"), "rtl"); }
    const bad: string[] = [];
    for (const tab of ["overview", "reception", "patients", "rad"]) {
      await openTab(page, tab); await page.waitForSelector(`[data-tab="${tab}"][aria-selected="true"]`); await page.waitForTimeout(250);
      bad.push(...(await axe(page, `${tab} ${lang}`)));
    }
    assert.deepEqual(bad, []); assert.deepEqual(problems, []);
    await context.close();
  });
}
