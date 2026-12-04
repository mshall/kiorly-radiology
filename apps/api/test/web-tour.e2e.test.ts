/**
 * OB-32 shared Kiorly tour and checklist, and the OB-29 Connect screen, in a real browser: the checklist opens on the person's path, the tour moves focus
 * to its popover and back, Escape closes it, a step whose feature is off for the centre is skipped, the Connect steps and advice render, and axe-core
 * (WCAG 2.1 A/AA + best practice) passes in light, dark, English and Arabic. Strict CSP: no violation. Skipped without browser tooling unless KX_REQUIRE_BROWSER=1.
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { buildServer } from "../src/http.ts";
import { buildSite, createWorld, who } from "./helpers.ts";
import type { World } from "./helpers.ts";

const here = new URL(".", import.meta.url).pathname; const req = createRequire(here);
const AXE = [process.env.AXE_CORE_PATH ?? "", `${here}../../../node_modules/axe-core/axe.min.js`].filter(Boolean).find((p) => existsSync(p));
let pw: any = null; try { pw = req("playwright"); } catch { try { pw = req(`${here}../../../../node_modules/playwright`); } catch { /* not installed */ } }
let w: World; let server: ReturnType<typeof buildServer>; let base = ""; let browser: any; let ok = false;

before(async () => {
  if (!pw || !AXE) { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  try { browser = await pw.chromium.launch(); } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("no browser"); return; }
  w = await createWorld(); server = buildServer(w.app, w.tokens); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; ok = true;
});
after(async () => { await browser?.close(); server?.close(); await w?.close(); });

async function open(token: string, o: { dark?: boolean; ar?: boolean; axe?: boolean } = {}) {
  // only the axe runs inject a script, so only they bypass the page's CSP
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...(o.axe ? { bypassCSP: true } : {}) }); const page = await context.newPage(); const problems: string[] = [];
  // an API answering 4xx/5xx on purpose (a refused input, an unconfigured integration) is not a page problem; CSP violations and page errors are
  page.on("console", (m: any) => { if ((m.type() === "error" && !/^Failed to load resource/.test(m.text())) || /Content Security Policy/i.test(m.text())) problems.push(m.text()); }); page.on("pageerror", (e: Error) => problems.push(e.message));
  await page.addInitScript(([t, theme, l]: string[]) => { try { sessionStorage.setItem("rm_token", t!); localStorage.setItem("rm_theme", theme!); localStorage.setItem("rm_lang", l!); localStorage.setItem("rm_tour", JSON.stringify({ dismissed: true })); } catch { /* */ } }, [token, o.dark ? "dark" : "light", o.ar ? "ar" : "en"]);
  await page.goto(`${base}/app/`);
  try { await page.waitForSelector("#ovcards .kpi", { timeout: 8000 }); }
  catch (e) { throw new Error(`overview did not render: status="${await page.textContent("#ovstatus")}" login=${await page.isVisible("#login")} cards=${await page.locator("#ovcards .kpi").count()} problems=${problems.join(" | ")}`); }
  return { context, page, problems };
}

test("checklist and tour: the owner path for an administrator, focus into the popover and back, Escape closes, a switched-off feature is skipped", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "tour" }); const adm = who.admin(s.orgId);
  const { context, page, problems } = await open(w.tokens.sign(adm, 3600));
  await page.click("#helpbtn"); await page.waitForSelector("#kuitour:not([hidden]) .kui-tour-list li");
  assert.equal(await page.inputValue("#kuitour select"), "owner");
  assert.equal(await page.locator("#kuitour .kui-tour-list li").count(), 5, "owner checklist: staff, PACS, catalogue, plan, Kiorex");
  await page.click("#kuitour .btn.primary"); await page.waitForSelector(".kui-tour-pop:not([hidden])");
  assert.equal(await page.evaluate(() => document.activeElement?.closest(".kui-tour-pop") !== null), true, "focus moves into the popover");
  assert.match(await page.textContent(".kui-tour-pop h3"), /Today at a glance/);
  await page.keyboard.press("Enter"); await page.waitForFunction(() => /Invite staff/.test(document.querySelector(".kui-tour-pop h3")?.textContent ?? ""));
  assert.equal(await page.getAttribute('[data-tab="admin"]', "aria-selected"), "true", "the tour opens the tab its step is on");
  await page.keyboard.press("Escape"); assert.equal(await page.isHidden(".kui-tour-pop"), true);
  // the centre switches its own PACS off: the PACS item and step are no longer offered
  await w.app.setConfig(adm, "flags", { enabled: [], disabled: ["radiology.pacs.dicomweb"] }, "no PACS yet");
  await page.reload(); await page.click('[data-tab="overview"]'); await page.waitForSelector("#ovcards .kpi"); await page.click("#helpbtn"); // the app reopens the last tab (Configuration, from the tour) await page.waitForSelector("#kuitour .kui-tour-list li");
  // the checklist re-renders once the switches are read: wait for the settled list
  await page.waitForFunction(() => document.querySelectorAll("#kuitour .kui-tour-list li").length === 4); // the PACS item is skipped while the feature is off
  assert.doesNotMatch(await page.textContent("#kuitour"), /Connect your PACS/);
  await page.selectOption("#kuitour select", "reception"); await page.waitForFunction(() => document.querySelectorAll("#kuitour .kui-tour-list li").length === 3);
  assert.deepEqual(problems, []);
  await context.close();
});

test("Connect screen: steps, advice and the request form render for an administrator; hidden for others", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "cx" });
  const { context, page, problems } = await open(w.tokens.sign(who.admin(s.orgId), 3600));
  await page.click('[data-tab="integrations"]'); await page.waitForSelector("#kxconnect:not([hidden]) #cxsteps li");
  assert.equal(await page.locator("#cxsteps li").count(), 8); assert.match(await page.textContent("#cxpolicy"), /Facility licence/);
  assert.match(await page.textContent("#cxpolicy"), /reviews by hand/);
  await page.fill("#cxpayout [name=payoutLabel]", "Main account"); await page.click("#cxpayout button"); await page.waitForFunction(() => /Done/.test(document.querySelector("#cxmsg")?.textContent ?? ""));
  await page.fill("#cxpayout [name=payoutLabel]", "12345678901234"); await page.click("#cxpayout button"); await page.waitForFunction(() => document.querySelector("#cxmsg")?.className === "err");
  await page.click("#cxtermsbtn"); await page.waitForFunction(() => /accepted/.test(document.querySelector("#cxtermsdone")?.textContent ?? ""));
  assert.deepEqual(problems, []); await context.close();
  const r = await open(w.tokens.sign(who.reception(s.orgId), 3600)); await r.page.click('[data-tab="integrations"]'); await r.page.waitForTimeout(400);
  assert.equal(await r.page.isHidden("#kxconnect"), true, "not shown without radiology.admin"); await r.context.close();
});

for (const [name, o] of [["light English", {}], ["dark English", { dark: true }], ["light Arabic RTL", { ar: true }], ["dark Arabic RTL", { dark: true, ar: true }]] as const) {
  test(`axe: checklist, tour popover and Connect: ${name}`, async (ctx) => {
    if (!ok) return ctx.skip("browser tooling not available");
    const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "tax" });
    const { context, page } = await open(w.tokens.sign(who.admin(s.orgId), 3600), { ...o, axe: true });
    await page.click("#helpbtn"); await page.waitForSelector("#kuitour .kui-tour-list li"); await page.click("#kuitour .btn.primary"); await page.waitForSelector(".kui-tour-pop:not([hidden])");
    await page.addScriptTag({ content: readFileSync(AXE!, "utf8") });
    const run = () => page.evaluate(async () => (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } }));
    let res = await run(); assert.deepEqual(res.violations.map((v: any) => `${v.id}: ${v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")).join(" | ")}`), []);
    await page.keyboard.press("Escape"); await page.click('[data-tab="integrations"]'); await page.waitForSelector("#kxconnect #cxsteps li");
    res = await run(); assert.deepEqual(res.violations.map((v: any) => `${v.id}: ${v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")).join(" | ")}`), []);
    if ("ar" in o) assert.equal(await page.getAttribute("html", "dir"), "rtl");
    await context.close();
  });
}
