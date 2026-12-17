#!/usr/bin/env node
// KFB guides: capture real screenshots of the running Kiorly Radiology staff web (private local stack, synthetic demo centre) with numbered-callout metadata.
//   RAD_BASE=http://127.0.0.1:4617 RAD_ORG=demo-imaging PLAYWRIGHT=<path to a playwright install> node tools/guides/capture-radiology.mjs
// Writes Docs/guides/radiology/screens/<locale>/<id>.png (clean), <id>.annotated.png (numbered badges drawn on the page) and <id>.json (callouts: step, label key, box).
// Nothing is faked: a shot that cannot be taken is written to screens/capture-report.json with the reason.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = new URL("../../", import.meta.url).pathname;
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");
const BASE = process.env.RAD_BASE ?? "http://127.0.0.1:4617", ORG = process.env.RAD_ORG ?? "demo-imaging";
const out = join(root, "Docs/guides/radiology/screens"); const report = [];
const SHOTS = [
  { id: "referral-claim-reception", guideId: "radiology.frontdesk.referral-claim", role: "reception", tab: "reception", before: async (p) => { await p.locator("form[data-act=claim]").scrollIntoViewIfNeeded(); }, callouts: [{ n: 1, key: "reception", sel: "[data-tab=reception]", step: "s1" }, { n: 2, key: "refRef", sel: "form[data-act=claim] input[name=reference]", step: "s2" }, { n: 3, key: "patientProof", sel: "form[data-act=claim] input[name=proof]", step: "s3" }, { n: 4, key: "claim", sel: "form[data-act=claim] button[type=submit]", step: "s4" }] },
  { id: "schedule-booking-new", guideId: "radiology.frontdesk.schedule-booking", role: "reception", tab: "reception", before: async (p) => { await p.click("#bknew"); await p.waitForSelector("#bkdialog[open]"); }, callouts: [{ n: 1, key: "svc", sel: "#bkform [name=serviceId]", step: "s3" }, { n: 2, key: "patient", sel: "#bkform [name=patientKey]", step: "s4" }, { n: 3, key: "machine", sel: "#bkform [name=equipmentId]", step: "s5" }, { n: 4, key: "start", sel: "#bkform [name=start]", step: "s6" }, { n: 5, key: "refId", sel: "#bkform [name=referralId]", step: "s7" }, { n: 6, key: "create", sel: "#bkform button[type=submit]", step: "s8" }] },
  { id: "worklist-exam-tech", guideId: "radiology.technician.worklist-exam", role: "technician", tab: "tech", wait: "#techlist .item, #techlist .empty, #techlist p", callouts: [{ n: 1, key: "tech", sel: "[data-tab=tech]", step: "s1" }, { n: 2, key: "worklist", sel: "#techlist", step: "s2-s7" }] },
  { id: "report-sign-radiologist", guideId: "radiology.clinician.sign-release", role: "radiologist", tab: "rad", wait: "#radlist .item", height: 1500, before: async (p) => { await p.locator("#radlist button.item", { hasText: /Draft|مسودة/ }).first().click(); await p.waitForSelector("#radeditor:not([hidden])"); }, callouts: [{ n: 1, key: "rad", sel: "[data-tab=rad]", step: "s1" }, { n: 2, key: "reportEditor", sel: "#restepper", step: "s2" }, { n: 3, key: "sign", sel: "[data-act2=sign]", step: "s3" }] },
  { id: "report-release-radiologist", guideId: "radiology.clinician.sign-release", role: "radiologist", tab: "rad", wait: "#radlist .item", height: 1500, before: async (p) => { await p.locator("#radlist button.item").first().click(); await p.waitForSelector("#radeditor:not([hidden])"); }, callouts: [{ n: 1, key: "reportEditor", sel: "#restepper", step: "s2" }, { n: 2, key: "release", sel: "[data-act2=release]", step: "s4" }] },
];
const browser = await chromium.launch();
for (const locale of ["en", "ar"]) {
  mkdirSync(join(out, locale), { recursive: true });
  for (const shot of SHOTS) {
    const ctx = await browser.newContext({ viewport: { width: 1600, height: shot.height ?? 1000 }, locale: locale === "ar" ? "ar-EG" : "en-US" }); const page = await ctx.newPage();
    try {
      const tok = (await (await fetch(`${BASE}/v1/auth/dev-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ orgSlug: ORG, role: shot.role }) })).json()).token;
      await page.addInitScript(([t, l]) => { try { sessionStorage.setItem("rm_token", t); localStorage.setItem("rm_lang", l); localStorage.setItem("kx-rail", "open"); } catch {} }, [tok, locale]);
      await page.goto(`${BASE}/app/?lang=${locale}#${shot.tab}`, { waitUntil: "networkidle" });
      await page.waitForSelector(`[data-tab=${shot.tab}][aria-selected=true]`, { timeout: 8000 });
      if (shot.wait) await page.waitForSelector(shot.wait, { timeout: 8000 });
      if (shot.before) await shot.before(page);
      await page.waitForTimeout(500);
      const dir = await page.evaluate(() => document.documentElement.dir); if ((locale === "ar") !== (dir === "rtl")) throw new Error(`language did not switch (dir=${dir})`);
      const meta = { id: shot.id, guideId: shot.guideId, locale, viewport: { width: 1600, height: shot.height ?? 1000 }, source: "synthetic demo centre on a private local stack", callouts: [] };
      for (const c of shot.callouts) { const loc = page.locator(c.sel).first(); const box = (await loc.count()) ? await loc.boundingBox() : null; if (!box) { report.push({ id: shot.id, locale, callout: c.key, status: "SELECTOR_NOT_VISIBLE" }); continue; } meta.callouts.push({ n: c.n, labelKey: c.key, step: c.step, box: Object.fromEntries(Object.entries(box).map(([k, v]) => [k, Math.round(v)])) }); }
      await page.screenshot({ path: join(out, locale, `${shot.id}.png`) });
      await page.evaluate((cs) => { for (const c of cs) { const b = document.createElement("div"); b.textContent = String(c.n); Object.assign(b.style, { position: "fixed", left: `${c.box.x - 6}px`, top: `${c.box.y - 10}px`, width: "22px", height: "22px", borderRadius: "11px", background: "#d9480f", color: "#fff", font: "700 13px/22px sans-serif", textAlign: "center", zIndex: 99999, boxShadow: "0 0 0 2px #fff" }); (document.querySelector("dialog[open]") ?? document.body).append(b); } }, meta.callouts);
      await page.screenshot({ path: join(out, locale, `${shot.id}.annotated.png`) });
      writeFileSync(join(out, locale, `${shot.id}.json`), JSON.stringify(meta, null, 1));
      report.push({ id: shot.id, locale, status: "CAPTURED", callouts: meta.callouts.length, of: shot.callouts.length });
    } catch (e) { report.push({ id: shot.id, locale, status: "FAILED", reason: String(e.message).split("\n")[0] }); }
    await ctx.close();
  }
}
await browser.close();
writeFileSync(join(out, "capture-report.json"), JSON.stringify({ generated: new Date().toISOString().slice(0, 10), base: "private local stack", report }, null, 1));
console.log(JSON.stringify(report));
