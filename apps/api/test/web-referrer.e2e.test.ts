// S21 referrer page in a real browser under the strict CSP: a referrer link in the URL fragment shows the referral (secret removed from the address bar), the
// released report opens on the page, a bad link says so; no console or CSP error. Axe runs over this page in web-ris (public pages, English and Arabic).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { createServer as net } from "node:net";
import type { AddressInfo } from "node:net";
import { createWorld, buildSite, fullFlow, who, chooseTheme } from "./helpers.ts";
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

test("a referrer link shows the referral and opens the released report; the secret leaves the address bar; a bad link is refused", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "refui" }); const f = await fullFlow(w, s, { hh: "09" }); await w.app.releaseReport(f.rad, f.reportId);
  const l = await w.app.issueReferrerPortalLink(who.reception(s.orgId), f.refId, { consentRef: "patient-consent-synthetic-ui", days: 7 });
  const context = await browser.newContext({ colorScheme: "light" }); await chooseTheme(context, "light"); const page = await context.newPage(); const problems: string[] = [];
  page.on("console", (m: any) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) problems.push(m.text()); });
  page.on("pageerror", (e: Error) => problems.push(e.message));
  await page.goto(`${base}/app/referrer.html#o=${encodeURIComponent(s.orgId)}&l=${l.linkId}&s=${l.secret}`);
  await page.waitForSelector("#rlist .item"); assert.match(await page.textContent("#rlist"), /Report available/); assert.ok(!page.url().includes(l.secret), "the secret is not left in the address bar");
  await page.click("#rlist button"); await page.waitForSelector("#rdoc *"); assert.ok((await page.textContent("#rdoc"))!.length > 20);
  const bad = await context.newPage(); await bad.goto(`${base}/app/referrer.html#o=${encodeURIComponent(s.orgId)}&l=${l.linkId}&s=wrong`); await bad.waitForFunction(() => /invalid|غير صالح/.test(document.querySelector("#rstatus")?.textContent ?? ""));
  assert.deepEqual(problems, []); await context.close();
});
