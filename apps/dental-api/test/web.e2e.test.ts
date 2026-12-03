import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { giveConsent, buildSite, createWorld, ok, who, STER_POLICY } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

/**
 * Real browser pass over the Dental workspace (Playwright + axe-core): sign in, chart a tooth on the odontogram, keyboard navigation, plan and billing screens,
 * English and Arabic (RTL), light and dark, desktop and a 375px phone. WCAG 2.1 A/AA and best-practice rules must report no violation; the strict CSP must hold
 * (no console error, no violation). Skipped when Playwright, a browser or axe-core is missing (KX_REQUIRE_BROWSER=1 turns that into a failure).
 */
const here = new URL(".", import.meta.url).pathname; const req = createRequire(here);
const find = (c: string[]) => c.find((p) => existsSync(p));
const AXE = find([process.env.AXE_CORE_PATH ?? "", `${here}../../../../../kiorly-lab/node_modules/axe-core/axe.min.js`, `${here}../../../../../kiorex-platform/node_modules/axe-core/axe.min.js`, `${here}../../../node_modules/axe-core/axe.min.js`, `${here}../../../../kiorly-radiology/node_modules/axe-core/axe.min.js`].filter(Boolean));
let pw: any = null; for (const p of ["playwright", `${here}../../../../../node_modules/playwright`, `${here}../../../../node_modules/playwright`]) { try { pw = req(p); break; } catch { /* next */ } }
let w: World; let browser: any; let base = ""; let s: Site; let token = ""; let ready = false;

before(async () => {
  if (!pw || !AXE) { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  try { browser = await pw.chromium.launch(); } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("no browser"); return; }
  w = await createWorld(); w.clock.t = Date.now(); base = w.base;
  s = await buildSite(w, { label: "ui" }); const dr = who.dentist(s.orgId), adm = who.admin(s.orgId), fd = { ...who.viewer(s.orgId), permissions: ["dental.view", "dental.front_desk"] };
  const prof = { fullName: "مريض تجريبي", phone: "+201000000001", locale: "ar", messagingOptIn: true, allergies: ["بنسلين"], conditions: [], medications: [] };
  ok(await w.call(fd, "POST", "/v1/patients", { patientRef: "p-ui", dob: "1988-04-04", profile: prof }));
  ok(await w.call(adm, "PUT", "/v1/config/fee-schedule", { currency: "EGP", pricesMinor: { "KD-EXAM": 30000, "KD-FILL-COMP": 80000 } }));
  ok(await w.call(adm, "PUT", "/v1/config/dental/ORGANIZATION", { reason: "ui test", value: { sterilization: STER_POLICY, chairTurnoverMinutes: 15 } }));
  await giveConsent(w, s.orgId, "p-ui", "c-ui");
  ok(await w.call(dr, "POST", "/v1/exams", { examId: "e-ui", patientRef: "p-ui", dentition: "PERMANENT" }));
  ok(await w.call(dr, "PUT", "/v1/exams/e-ui/teeth/16", { findings: [{ condition: "CARIES", surfaces: ["O", "M"] }] })); ok(await w.call(dr, "PUT", "/v1/exams/e-ui/teeth/36", { findings: [{ condition: "MISSING" }] }));
  ok(await w.call(dr, "POST", "/v1/plans", { planId: "pl-ui", patientRef: "p-ui", items: [{ id: "i1", procedureCode: "KD-EXAM", phase: 1 }, { id: "i2", procedureCode: "KD-FILL-COMP", phase: 2, tooth: 16, surfaces: ["O"], dependsOn: ["i1"] }] }));
  ok(await w.call(dr, "POST", "/v1/plans/pl-ui/present", {})); ok(await w.call(dr, "POST", "/v1/plans/pl-ui/accept", { by: "PATIENT", consentRef: "c-ui" }));
  const day = new Date(); day.setUTCHours(10, 0, 0, 0);
  ok(await w.call(fd, "POST", "/v1/appointments", { appointmentId: "a-ui", patientRef: "p-ui", chairId: "chair1", dentistId: "dr-1", reason: "حشو", start: day.toISOString(), end: new Date(day.getTime() + 1800000).toISOString() }));
  const b = { ...who.viewer(s.orgId), permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"] };
  ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: "inv-ui", patientRef: "p-ui", planId: "pl-ui", itemIds: ["i1"] })); ok(await w.call(b, "POST", "/v1/invoices/inv-ui/issue", {}));
  token = w.tokens.sign({ userId: "dr-1", orgId: s.orgId, role: "STAFF", permissions: ["dental.view", "dental.chart", "dental.sign", "dental.plan", "dental.treat", "dental.imaging.request", "dental.billing.view", "dental.prescribe", "dental.front_desk", "dental.admin", "dental.billing.manage", "dental.lab.manage", "dental.sterilization.manage", "dental.assist", "dental.consent.manage"], credentialStatus: "VERIFIED" }, 3600);
  ready = true;
});
after(async () => { await browser?.close(); await w?.close(); });

async function open(opts: { lang: "en" | "ar"; scheme: "light" | "dark"; w: number; h: number }) {
  const ctx = await browser.newContext({ viewport: { width: opts.w, height: opts.h }, colorScheme: opts.scheme, locale: opts.lang === "ar" ? "ar-EG" : "en-GB" });
  const page = await ctx.newPage(); const problems: string[] = [];
  page.on("console", (m: any) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) problems.push(m.text()); }); page.on("pageerror", (e: Error) => problems.push(e.message));
  await page.addInitScript(([t, l, sc]: string[]) => { try { if (sessionStorage.getItem("kd_seeded")) return; sessionStorage.setItem("kd_seeded", "1"); sessionStorage.setItem("kd_token", t!); localStorage.setItem("kd_lang", l!); localStorage.setItem("kd_theme", sc!); } catch { /* */ } }, [token, opts.lang, opts.scheme]);
  return { ctx, page, problems };
}
const axe = async (page: any, label: string) => {
  await page.evaluate(readFileSync(AXE!, "utf8")); // evaluated through the debugger protocol, so the page keeps its strict CSP
  const r = await page.evaluate(async () => (await (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } })).violations.map((v: any) => ({ id: v.id, n: v.nodes.length, impact: v.impact, sample: v.nodes[0]?.html?.slice(0, 160) })));
  return r.map((v: any) => ({ ...v, where: label }));
};
const go = async (page: any, hash: string, wait = "main h1, main h2, main .empty") => { await page.goto(`${base}/app/#${hash}`); try { await page.waitForSelector(wait, { timeout: 6000 }); } catch (e) { throw new Error(`${hash}: "${wait}" not found; page shows: ${(await page.locator("main").innerText()).slice(0, 300)}`); } await page.waitForTimeout(250); };

test("odontogram workflow in the browser: chart a tooth, surfaces from the chart and from the panel, keyboard navigation, sign; saved through the API", async (ctx) => {
  if (!ready) return ctx.skip("browser tooling not available");
  const { page, problems, ctx: bc } = await open({ lang: "en", scheme: "light", w: 1280, h: 900 });
  await go(page, "/patients/p-ui/chart", ".odo-svg");
  assert.equal(await page.locator("g.tooth").count(), 32, "32 permanent teeth");
  assert.ok((await page.locator('g.tooth[data-fdi="16"] polygon.srf.caries').count()) === 2, "caries on O and M is drawn with the caries pattern class");
  assert.ok((await page.locator('g.tooth[data-fdi="36"].missing').count()) === 1);
  await page.click('g.tooth[data-fdi="26"] .num'); await page.waitForSelector("text=Add a finding");
  await page.locator('.card button.chip:has-text("O ·")').click(); await page.locator('.card button.chip:has-text("D ·")').click();
  await page.selectOption('.card select >> nth=0', "RESTORATION"); await page.click('button:has-text("Add finding")'); await page.waitForSelector('g.tooth[data-fdi="26"] polygon.srf.restoration');
  const exam = ok(await w.call(who.dentist(s.orgId), "GET", "/v1/exams/e-ui")); assert.deepEqual(exam.findings["26"][0].surfaces, ["D", "O"]); assert.equal(exam.findings["26"][0].material, "COMPOSITE");
  // clicking a surface in the drawing toggles it
  await page.click('g.tooth[data-fdi="46"] .num'); await page.click('g.tooth[data-fdi="46"] polygon.srf >> nth=4'); assert.equal(await page.locator('g.tooth[data-fdi="46"] polygon.srf.on').count(), 1);
  // keyboard: arrow keys move focus along the arch; Enter selects
  await page.focus('g.tooth[data-fdi="11"]'); await page.keyboard.press("ArrowRight"); assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-fdi")), "21"); await page.keyboard.press("Enter"); await page.waitForSelector("h2:has-text('21')");
  // numbering systems change the labels
  await page.click('button:has-text("Universal")'); assert.match(await page.locator('g.tooth[data-fdi="16"] .num').textContent(), /^3$/); await page.click('button:has-text("FDI")');
  await page.click('button:text-is("Sign")'); await page.click('.modal button:text-is("Sign")'); await page.waitForSelector('text=Signed'); assert.equal(ok(await w.call(who.dentist(s.orgId), "GET", "/v1/exams/e-ui")).status, "SIGNED");
  assert.deepEqual(problems, []); await bc.close();
});

for (const lang of ["en", "ar"] as const) for (const scheme of ["light", "dark"] as const) for (const [name, vw, vh] of [["desktop", 1280, 900], ["phone", 375, 780]] as const) {
  test(`axe (WCAG 2.2 A/AA + best practice), strict CSP and no horizontal scroll: ${lang} ${scheme} ${name}`, async (ctx) => {
    if (!ready) return ctx.skip("browser tooling not available");
    const { page, problems, ctx: bc } = await open({ lang, scheme, w: vw, h: vh }); const found: any[] = [];
    for (const [hash, sel] of [["/today", "main .stat"], ["/patients", "main table, main .empty"], ["/patients/p-ui", "main .card"], ["/patients/p-ui/chart", ".odo-svg"], ["/patients/p-ui/perio", "main .banner, main .empty, .perio"], ["/patients/p-ui/plans", ".phase"], ["/patients/p-ui/notes", "main .empty, main .card"], ["/patients/p-ui/files", "main table, main .empty, main .banner"], ["/patients/p-ui/consents", "table"], ["/patients/p-ui/rx", "main .banner"], ["/patients/p-ui/billing", "main table"], ["/schedule", ".sched"], ["/recalls", "main table, main .empty"], ["/billing", "main table, main .empty"], ["/lab", "main .empty, main table"], ["/sterilization", "main .empty, main table"], ["/reports", ".stat"], ["/settings/readiness", "ol"], ["/settings/general", ".form"], ["/settings/fees", "table"], ["/settings/forms", "main .empty, main table"], ["/settings/integrations", ".stat"], ["/settings/audit", "main table, main .banner"]] as const) {
      await go(page, hash, sel);
      assert.equal(await page.evaluate(() => document.documentElement.dir), lang === "ar" ? "rtl" : "ltr"); assert.equal(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1), true, `${hash}: horizontal scroll at ${vw}px`);
      found.push(...(await axe(page, `${hash}`)));
      if (process.env.KX_UI_SHOTS) await page.screenshot({ path: `${process.env.KX_UI_SHOTS}/${lang}-${scheme}-${name}${hash.replace(/[^a-z0-9]+/gi, "-")}.png`, fullPage: true });
    }
    assert.deepEqual(found, [], `axe violations (${lang} ${scheme} ${name}): ${JSON.stringify(found)}`);
    assert.deepEqual(problems, [], "no console error and no CSP violation"); await bc.close();
  });
}

test("Arabic uses Arabic-Indic digits and right-to-left layout; the language switch persists; sign-out returns to the sign-in page", async (ctx) => {
  if (!ready) return ctx.skip("browser tooling not available");
  const { page, ctx: bc } = await open({ lang: "ar", scheme: "light", w: 1280, h: 900 }); await go(page, "/patients/p-ui/chart", ".odo-svg");
  assert.match(await page.locator('g.tooth[data-fdi="16"] .num').textContent(), /^16$/, "Western digits by default, as in the staff app"); assert.equal(await page.evaluate(() => document.documentElement.lang), "ar");
  ok(await w.call(who.admin(s.orgId), "PUT", "/v1/config/dental/ORGANIZATION", { reason: "digits", value: { arabicDigits: true, sterilization: STER_POLICY, chairTurnoverMinutes: 15 } })); await go(page, "/patients/p-ui/chart", ".odo-svg"); await page.reload(); await page.waitForSelector(".odo-svg");
  assert.match(await page.locator('g.tooth[data-fdi="16"] .num').textContent(), /^١٦$/, "Arabic-Indic digits when the clinic chooses them");
  ok(await w.call(who.admin(s.orgId), "PUT", "/v1/config/dental/ORGANIZATION", { reason: "digits off", value: { arabicDigits: false, sterilization: STER_POLICY, chairTurnoverMinutes: 15 } }));
  await page.click("#langBtn"); await page.waitForSelector("g.tooth"); assert.equal(await page.evaluate(() => document.documentElement.dir), "ltr"); assert.equal(await page.evaluate(() => localStorage.getItem("kd_lang")), "en");
  await page.click("#outBtn"); await page.waitForSelector("#login:not([hidden])"); assert.equal(await page.evaluate(() => sessionStorage.getItem("kd_token")), null); await bc.close();
});

test("plan screen: completing a session from the screen applies the clinical rule; billing screen takes a payment", async (ctx) => {
  if (!ready) return ctx.skip("browser tooling not available");
  const { page, problems, ctx: bc } = await open({ lang: "en", scheme: "light", w: 1280, h: 900 }); await go(page, "/patients/p-ui/plans", ".phase");
  assert.ok((await page.locator(".phase").count()) === 2); await page.locator('.item:has-text("Comprehensive examination") button:has-text("Complete a session")').click(); await page.waitForSelector('.item:has-text("Comprehensive examination"):has-text("1/1")');
  assert.equal(ok(await w.call(who.dentist(s.orgId), "GET", "/v1/plans/pl-ui")).plan.items[0].status, "DONE");
  await go(page, "/patients/p-ui/billing", "table"); await page.click('button:has-text("Take payment")'); await page.click('.modal button:has-text("Save")'); await page.waitForSelector('.badge:text-is("Paid")');
  assert.equal(ok(await w.call({ ...who.viewer(s.orgId), permissions: ["dental.view", "dental.billing.view"] }, "GET", "/v1/invoices/inv-ui")).state, "PAID");
  assert.deepEqual(problems, []); await bc.close();
});

test("screenshots for the docs (only when KD_SCREENSHOTS names a folder)", async (ctx) => {
  const dir = process.env.KD_SCREENSHOTS; if (!ready || !dir) return ctx.skip("opt-in");
  for (const [lang, scheme, vw, vh, tag] of [["en", "light", 1360, 900, "en-light"], ["ar", "dark", 1360, 900, "ar-dark"], ["en", "light", 390, 844, "phone"]] as const) {
    const { page, ctx: bc } = await open({ lang, scheme, w: vw, h: vh });
    for (const [hash, sel, name] of [["/patients/p-ui/chart", ".odo-svg", "chart"], ["/patients/p-ui/plans", ".phase", "plans"], ["/schedule", ".sched", "schedule"], ["/today", ".stat", "today"], ["/patients/p-ui/perio", "main", "perio"], ["/settings/readiness", "ol", "readiness"]] as const) {
      await go(page, hash, sel); if (name === "chart") { await page.click('g.tooth[data-fdi="16"] .num'); await page.waitForTimeout(200); } await page.screenshot({ path: `${dir}/${name}-${tag}.png` });
    }
    await bc.close();
  }
});
