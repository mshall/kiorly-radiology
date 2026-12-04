// The operations tab in a real browser under the strict CSP: a digital form saved and published (S03), stock received and listed (S10), a data request
// recorded and its identity checked (S19), the claims list (S06); no console or CSP error. Axe runs over this tab in web-ris (light, dark, Arabic, phone).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { createServer as net } from "node:net";
import type { AddressInfo } from "node:net";
import { createWorld, buildSite, who, openTab, chooseTheme } from "./helpers.ts";
import type { World } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

const here = new URL(".", import.meta.url).pathname; const req = createRequire(here);
const AXE = [process.env.AXE_CORE_PATH ?? "", `${here}../../../node_modules/axe-core/axe.min.js`].filter(Boolean).find((p) => existsSync(p));
let pw: any = null; try { pw = req("playwright"); } catch { try { pw = req(`${here}../../../../node_modules/playwright`); } catch { /* */ } }
let w: World; let server: ReturnType<typeof buildServer>; let base = ""; let browser: any; let ok = false;
before(async () => {
  if (!pw || !AXE) { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  try { browser = await pw.chromium.launch(); } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("no browser"); return; }
  const free = await new Promise<number>((r) => { const s = net().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
  base = `http://127.0.0.1:${free}`; w = await createWorld(() => ({ publicBaseUrl: base })); server = buildServer(w.app, w.tokens);
  await new Promise<void>((r) => server.listen(free, "127.0.0.1", r)); ok = true;
});
after(async () => { await browser?.close(); server?.close(); await w?.close(); });

test("operations tab: form saved and published, stock received, data request recorded and identity checked; no CSP or console error", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "opsui" }); const adm = who.admin(s.orgId);
  await w.app.defineStockItem(adm, { sku: "SYN-CONTRAST-50", name: "Synthetic contrast 50 ml", unit: "vial", tracksLots: true, tracksExpiry: true, min: 2, max: 20 });
  const full = { ...adm, permissions: [...new Set([...adm.permissions, ...who.reception(s.orgId).permissions])] };
  const context = await browser.newContext({ colorScheme: "light" }); await chooseTheme(context, "light"); const page = await context.newPage(); const problems: string[] = [];
  page.on("console", (m: any) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) problems.push(m.text()); });
  page.on("pageerror", (e: Error) => problems.push(e.message));
  await page.addInitScript((t: string) => { try { sessionStorage.setItem("rm_token", t); } catch { /* */ } }, w.tokens.sign(full, 3600));
  await page.goto(`${base}/app/`); await openTab(page, "ops"); await page.waitForSelector("#oplforms > *");
  await page.fill("#opformform [name=templateRef]", "us-prep-ui"); await page.fill("#opformform [name=titleEn]", "Before your scan"); await page.fill("#opformform [name=titleAr]", "قبل الفحص");
  await page.fill("#opformform [name=fields]", "fasted | YES_NO | Have you fasted? | هل أنت صائم؟ | required"); await page.click("#opformform button[type=submit]");
  await page.waitForSelector('#oplforms button:has-text("Publish")'); await page.click('#oplforms button:has-text("Publish")'); await page.waitForFunction(() => /Published/.test(document.querySelector("#oplforms")?.textContent ?? ""));
  await page.fill("#opstockform [name=sku]", "SYN-CONTRAST-50"); await page.fill("#opstockform [name=qty]", "5"); await page.fill("#opstockform [name=lotNo]", "LOT-UI-1"); await page.fill("#opstockform [name=expiresOn]", "2028-01-31");
  await page.click("#opstockform button[type=submit]"); await page.waitForFunction(() => /SYN-CONTRAST-50 · 5/.test(document.querySelector("#oplstock")?.textContent ?? ""));
  await page.fill("#opdsform [name=patientKey]", s.patientKey); await page.selectOption("#opdsform [name=kind]", "ACCESS"); await page.click("#opdsform button[type=submit]");
  await page.waitForSelector('#oplds button:has-text("Identity checked")'); await page.click('#oplds button:has-text("Identity checked")'); await page.waitForFunction(() => /Identity verified/.test(document.querySelector("#oplds")?.textContent ?? ""));
  assert.match(await page.textContent("#oplclaims"), /No claims/);
  assert.deepEqual(problems, []); await context.close();
});
