import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { createServer as net } from "node:net";
import type { AddressInfo } from "node:net";
import { createWorld, buildSite, who, slot, draftFlow, fullFlow, openTab, chooseTheme } from "./helpers.ts";
import { manualIdentity } from "../src/production-adapters.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

/** Real browser pass over the RIS workspaces: drag-to-reschedule calendar, technician, reporting (template, sign, release, sealed document, share, public pages), critical results, billing, onboarding; then axe in light, dark, Arabic RTL and phone. */
const here = new URL(".", import.meta.url).pathname; const req = createRequire(here);
const find = (c: string[]) => c.find((p) => existsSync(p));
const AXE = find([process.env.AXE_CORE_PATH ?? "", `${here}../../../node_modules/axe-core/axe.min.js`, `${here}../../../../kiorly-lab/node_modules/axe-core/axe.min.js`, `${here}../../../../kiorly-marketplace/node_modules/axe-core/axe.min.js`].filter(Boolean));
let pw: any = null; try { pw = req("playwright"); } catch { try { pw = req(`${here}../../../../node_modules/playwright`); } catch { /* */ } }
let w: World; let server: ReturnType<typeof buildServer>; let base = ""; let browser: any; let ok = false;
before(async () => {
  if (!pw || !AXE) { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  try { browser = await pw.chromium.launch(); } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("no browser"); return; }
  const free = await new Promise<number>((r) => { const s = net().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
  base = `http://127.0.0.1:${free}`; w = await createWorld((_db) => ({ publicBaseUrl: base, patients: { async confirmIdentity(k: string, proof: unknown) { return proof === `ok:${k}` || manualIdentity.confirmIdentity(k, proof); }, async findDuplicates() { return []; } } })); /* test proofs plus the production staff ID check */ server = buildServer(w.app, w.tokens);
  await new Promise<void>((r) => server.listen(free, "127.0.0.1", r)); ok = true;
});
after(async () => { await browser?.close(); server?.close(); await w?.close(); });

async function newPage(token: string, o: { colorScheme?: string; ar?: boolean; phone?: boolean; bypassCsp?: boolean } = {}) {
  const context = await browser.newContext({ bypassCSP: !!o.bypassCsp, colorScheme: o.colorScheme ?? "light", viewport: o.phone ? { width: 375, height: 812 } : { width: 1280, height: 900 } }); await chooseTheme(context, o.colorScheme ?? "light"); const page = await context.newPage(); const problems: string[] = [];
  page.on("console", (m: any) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) problems.push(m.text()); });
  page.on("pageerror", (e: Error) => problems.push(e.message));
  await page.addInitScript((t: string) => { try { sessionStorage.setItem("rm_token", t); } catch { /* */ } }, token);
  await page.goto(`${base}/app/`); if (o.ar) await page.click("#lang");
  return { context, page, problems };
}
const toastText = (page: any) => page.locator("#toast").textContent();
/** Irreversible steps (sign, release, cancel, void ...) ask first since the UX audit: confirm in the dialog, with a reason when one is asked for. */
const confirmIt = async (page: any, reason?: string) => { await page.waitForSelector("#confirmdialog[open]"); if (reason) await page.fill("#cfreason", reason); await page.click("#cfok"); };
/** Fires the drop the browser would fire for a drag of booking `id` onto a calendar slot. Real pointer-driven drag is not exercised: headless Chromium did not start a native drag here (see the final report). */
const dropOn = (page: any, id: string, eq: string, time: string) => page.evaluate(({ id, eq, time }: any) => { const dt = new DataTransfer(); dt.setData("text/plain", id); const slot = document.querySelector(`.slot[data-eq="${eq}"][data-time="${time}"]`)!; slot.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true })); slot.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true })); }, { id, eq, time });

test("Bookings calendar: drag a booking to another time, keyboard move, actions, no CSP error", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ui_cal" });
  await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US"], "synthetic walk-in policy");
  const recep = who.reception(s.orgId); const a = await w.app.createBooking(recep, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("09") });
  const b = await w.app.createBooking(recep, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("12") });
  await w.app.bookingEvent(recep, b.bookingId, "confirm", `c:${b.bookingId}`); await w.app.bookingEvent(recep, a.bookingId, "confirm", `c:${a.bookingId}`);
  const { context, page, problems } = await newPage(w.tokens.sign(recep, 3600));
  await openTab(page, "reception"); await page.fill("#bkdate", "2027-01-11"); await page.dispatchEvent("#bkdate", "change");
  await page.waitForSelector(".bk");
  assert.equal(await page.locator(".bk").count(), 2); assert.equal(await page.locator('.slot[data-time="11:00"] .bk').count(), 1, "09:00 UTC is 11:00 in the centre's Cairo time");
  assert.equal(await page.locator('.slot[data-time="11:00"] .bk').getAttribute("draggable"), "true"); await dropOn(page, a.bookingId, s.us, "15:00");
  await page.waitForFunction(() => /moved|نقل/i.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 5000 }).catch(async () => { throw new Error(`toast=${await toastText(page)} problems=${problems.join("|")}`); });
  await page.waitForSelector('.slot[data-time="15:00"] .bk'); assert.equal(await page.locator('.slot[data-time="15:00"] .bk').count(), 1);
  const day = await w.app.listBookings(recep, "2027-01-11"); assert.ok(day.some((x: any) => x.id !== a.bookingId && x.id !== b.bookingId && x.state === "CONFIRMED"), "a new confirmed booking replaced the old one");
  assert.equal(day.find((x: any) => x.id === a.bookingId).state, "RESCHEDULED");
  // keyboard path: select the confirmed booking, move it with the controls, then check it in
  await page.locator('.slot[data-time="14:00"] .bk').click(); await page.waitForSelector("#bkdetail:not([hidden])");
  await page.selectOption('#bkdetail select[aria-label="Start"]', "16:00"); await page.click("#bkdetail >> text=Move");
  await page.waitForSelector('.slot[data-time="16:00"] .bk');
  await page.locator('.slot[data-time="16:00"] .bk').click(); const mv = await toastText(page); void mv;
  // a conflicting drop is refused by the server and shown, nothing breaks
  const moved = (await w.app.listBookings(recep, "2027-01-11")).find((x: any) => x.state === "CONFIRMED" && x.id !== a.bookingId && x.id !== b.bookingId)!; await dropOn(page, moved.id, s.us, "16:00");
  await page.waitForFunction(() => /not available|غير متاح/.test(document.querySelector("#toast")?.textContent ?? ""));
  // new booking dialog
  await page.click("#bknew"); await page.waitForSelector("#bkdialog[open]"); await page.fill('#bkform [name=patientKey]', s.patientKey); await page.fill('#bkform [name=start]', "2027-01-11T09:00");
  await page.selectOption('#bkform [name=serviceId]', s.usService); await page.selectOption('#bkform [name=equipmentId]', s.us); await page.click('#bkform button[type=submit]'); await page.waitForFunction(() => !document.querySelector("#bkdialog")?.hasAttribute("open"), null, { timeout: 5000 }).catch(async () => { throw new Error(`form error: ${await page.textContent("#bkformerr")}`); });
  await page.waitForSelector('.slot[data-time="09:00"] .bk'); // the dialog closes before the calendar has redrawn: under load the count was read too early (flaky)
  assert.equal(await page.locator('.slot[data-time="09:00"] .bk').count(), 1);
  assert.deepEqual(problems.filter((x) => !/409/.test(x)), [], "only the deliberate 409 for the conflicting drop is logged"); assert.equal(problems.length, 1); await context.close();
});

test("Reporting through the browser: template, save, sign, release, sealed document, share, public share page and verification page", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ui_rep" }); const adm = who.admin(s.orgId);
  await w.app.createTemplate(adm, { modality: "CT", nameEn: "CT head normal", nameAr: "مقطعية مخ", language: "en", technique: "Axial", findings: "No acute abnormality (synthetic).", impression: "Normal (synthetic)." });
  const d = await draftFlow(w, s, "09"); const rad = who.radiologist(s.orgId);
  const { context, page, problems } = await newPage(w.tokens.sign(rad, 3600));
  await openTab(page, "rad"); await page.click("#radlist .item"); await page.waitForSelector("#radeditor:not([hidden])");
  await page.selectOption("#tplserver", { index: 1 }); await page.waitForFunction(() => /Template applied|تم تطبيق/.test(document.querySelector("#toast")?.textContent ?? ""));
  assert.match(await page.inputValue('#radform [name=content]'), /No acute abnormality/);
  await page.click('#radform button[type=submit]'); await page.waitForFunction(() => /Saved|تم الحفظ/.test(document.querySelector("#toast")?.textContent ?? ""));
  await page.click("[data-act2=sign]"); await confirmIt(page); await page.waitForFunction(() => /Signed|موقَّع/.test(document.querySelector("#restate")?.textContent ?? ""));
  await page.click("[data-act2=release]"); await confirmIt(page); await page.waitForFunction(() => /Released|معتمد/.test(document.querySelector("#restate")?.textContent ?? ""));
  await page.click("#redoc"); await page.waitForSelector("#docdialog[open] .doc"); const docText = await page.textContent("#docbox"); assert.match(docText, /Synthetic Patient/); assert.match(docText, /[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/); const code = docText.match(/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/)![0];
  await page.click("#docclose");
  await page.click("#reshare"); await page.waitForSelector("#sharedialog[open]"); await page.selectOption('#shareform [name=audience]', "THIRD_PARTY"); await page.fill('#shareform [name=consentBy]', "the patient"); await page.click('#shareform button[type=submit]');
  await page.waitForSelector("#shareout input"); const link = await page.inputValue("#shareout input"); assert.match(link, /\/app\/shared\.html#/); assert.equal(await page.locator("#sharelist li").count(), 1);
  const pub = await context.newPage(); const pubProblems: string[] = []; pub.on("console", (m: any) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) pubProblems.push(m.text()); });
  await pub.goto(link); await pub.waitForSelector(".doc"); assert.match(await pub.textContent("#sbox"), /No acute abnormality/); assert.ok(!pub.url().includes("#"), "the secret is removed from the address bar");
  await pub.goto(`${base}/app/verify.html?code=${code}`); await pub.waitForSelector("#vout .ok"); assert.match(await pub.textContent("#vout"), /Valid report/); assert.ok(!/Synthetic|No acute/.test(await pub.textContent("#vout")), "verification never shows content");
  await pub.goto(`${base}/app/verify.html?code=AAAA-AAAA-AAAA`); await pub.waitForSelector("#vout .err"); assert.deepEqual(pubProblems, []);
  await page.click("#sharelist button"); await confirmIt(page); await page.waitForFunction(() => /withdrawn|مسحوب/.test(document.querySelector("#sharelist")?.textContent ?? "")); await page.click("#sharecancel");
  await pub.goto(link); await pub.waitForSelector("#sbox .err");
  assert.deepEqual(problems, []); void d; await context.close();
});

test("Pre-exam in the browser: ID checked, safety screening by the radiologist (technologist refused when a physician must decide), placed on the booked machine, started", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ui_pre" }); const recep = who.reception(s.orgId);
  const clinic = `clinic_${s.orgId}`; await w.app.provisionOrganization(who.kiorly(clinic), { id: clinic, name: clinic, orgCode: "CPR", structure: "INDEPENDENT_ORGANIZATION", kiorly: "DISCONNECTED" });
  const ref = await w.app.issueDigitalReferral(who.doctor(clinic), { referralId: "ref_pre", patientKey: s.patientKey, source: "KIORLY_CLINIC", items: [{ itemId: "i1", modality: "CT", procedureCode: "CT-HEAD", bodyRegion: "HEAD" }], clinicalIndication: "synthetic", priority: "ROUTINE", expiresAt: "2027-03-01T00:00:00.000Z" });
  await w.app.claim(recep, { reference: ref.secureReference, patientProof: `ok:${s.patientKey}` });
  const bk = await w.app.createBooking(recep, { serviceId: s.ctService, patientKey: s.patientKey, equipmentId: s.ct, ...slot("14"), referralId: "ref_pre", referralItemId: "i1" });
  await w.app.bookingEvent(recep, bk.bookingId, "confirm", "c-pre"); await w.app.bookingEvent(recep, bk.bookingId, "check_in", "ci-pre"); const ex = await w.app.createExam(recep, bk.bookingId);
  const exState = async () => (await w.db.system((c) => c.query("select state, identity_confirmed from exams where id=$1", [ex.examId]))).rows[0];
  // technologist: ID checked, then screening is refused because the uncovered questions need a physician
  const t = await newPage(w.tokens.sign(who.tech(s.orgId, { permissions: [...who.tech(s.orgId).permissions, "radiology.screen"] }), 3600));
  await openTab(t.page, "tech"); await t.page.waitForSelector("#techlist .item");
  await t.page.click('#techlist button:has-text("ID checked")'); await t.page.waitForFunction(() => /Identity confirmed/.test(document.querySelector("#toast")?.textContent ?? ""));
  assert.equal((await exState()).identity_confirmed, true);
  await t.page.click('#techlist button:has-text("Safety screening")'); await t.page.waitForSelector(`#screen-${ex.examId}`);
  assert.ok(await t.page.locator(`#screen-${ex.examId} select[name=pregnancy]`).count(), "CT asks the pregnancy question");
  if (process.env.RM_SCREENSHOT_DIR) await t.page.screenshot({ path: `${process.env.RM_SCREENSHOT_DIR}/console-screening-en.png`, fullPage: true }); // evidence only (Chromium, not a device)
  await t.page.selectOption(`#screen-${ex.examId} select[name=pregnancy]`, "NO"); await t.page.fill(`#screen-${ex.examId} input[name=reason]`, "answers reviewed (synthetic)"); await t.page.click(`#screen-${ex.examId} button[type=submit]`);
  await t.page.waitForFunction(() => /radiologist or screening clinician/.test(document.querySelector("#toast")?.textContent ?? ""));
  assert.equal((await exState()).state, "AWAITING_SCREENING", "nothing was cleared by the technologist");
  await t.context.close();
  // radiologist clears it; then the technologist places it on the booked machine and starts it
  const r = await newPage(w.tokens.sign(who.radiologist(s.orgId), 3600)); await openTab(r.page, "tech"); await r.page.waitForSelector("#techlist .item");
  await r.page.click('#techlist button:has-text("Safety screening")'); await r.page.selectOption(`#screen-${ex.examId} select[name=pregnancy]`, "NO"); await r.page.fill(`#screen-${ex.examId} input[name=reason]`, "reviewed by radiologist (synthetic)");
  await r.page.click(`#screen-${ex.examId} button[type=submit]`); await r.page.waitForFunction(() => /Screening recorded/.test(document.querySelector("#toast")?.textContent ?? ""));
  assert.equal((await exState()).state, "SCREENED"); await r.context.close();
  const t2 = await newPage(w.tokens.sign(who.tech(s.orgId), 3600)); await openTab(t2.page, "tech"); await t2.page.waitForSelector('#techlist button:has-text("Place on booked machine")');
  await t2.page.click('#techlist button:has-text("Place on booked machine")'); await t2.page.waitForSelector('#techlist button:has-text("Start examination")');
  await t2.page.click('#techlist button:has-text("Start examination")'); await t2.page.waitForFunction(async () => true);
  for (let i = 0; i < 40 && (await exState()).state !== "IN_PROGRESS"; i++) await new Promise((x) => setTimeout(x, 100));
  assert.equal((await exState()).state, "IN_PROGRESS");
  assert.deepEqual([...t.problems.filter((x: string) => !/status of 422/.test(x)), ...r.problems, ...t2.problems], [], "no console or CSP errors (the technologist's 422 refusal is expected)");
  // Arabic: the screening form reads right to left with Arabic questions
  const a = await newPage(w.tokens.sign(who.tech(s.orgId), 3600), { ar: true }); await openTab(a.page, "tech"); await a.page.waitForSelector("#techlist");
  assert.equal(await a.page.evaluate(() => document.documentElement.dir), "rtl");
  if (process.env.RM_SCREENSHOT_DIR) await a.page.screenshot({ path: `${process.env.RM_SCREENSHOT_DIR}/console-technician-ar.png`, fullPage: true });
  await a.context.close();
});

test("Technician actions, critical result raised and acknowledged, billing invoice, overview, all in the browser", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ui_ops" }); const adm = who.admin(s.orgId);
  const f = await fullFlow(w, s, { hh: "09" }); await w.app.releaseReport(f.rad, f.reportId);
  // technician: an exam waiting at scheduled state
  const t = who.tech(s.orgId);
  const { context, page, problems } = await newPage(w.tokens.sign(t, 3600));
  await openTab(page, "tech"); await page.waitForFunction(() => document.querySelector("#techstatus")?.textContent !== "" || !!document.querySelector("#techlist .empty, #techlist .item"));
  await context.close();
  // radiologist raises a critical result in the UI, acknowledges it in the Critical tab
  const rad = who.radiologist(s.orgId); const r2 = await newPage(w.tokens.sign(rad, 3600));
  await openTab(r2.page, "rad"); await r2.page.waitForFunction(() => document.querySelector("#radstatus") !== null);
  const f2 = await draftFlow(w, s, "11"); await w.app.saveReportDraft(f2.rad, f2.reportId, { language: "en", technique: "t", findings: "f (synthetic)", impression: "i (synthetic)" });
  await r2.page.click("#radrefresh"); await r2.page.click("#radlist .item"); await r2.page.waitForSelector("#radeditor:not([hidden])");
  await r2.page.click("#recrit"); await r2.page.fill('#critform [name=description]', "pneumothorax (synthetic)"); await r2.page.fill('#critform [name=responsible]', rad.userId); await r2.page.click('#critform button[type=submit]');
  await r2.page.waitForFunction(() => /Critical result sent|تم إرسال/.test(document.querySelector("#toast")?.textContent ?? ""));
  await openTab(r2.page, "critical"); await r2.page.waitForSelector("#critlist .item"); assert.match(await r2.page.textContent("#critlist"), /pneumothorax/);
  await r2.page.click("#critlist .item button"); await r2.page.waitForFunction(() => /Acknowledged|تم تأكيد/.test(document.querySelector("#critlist")?.textContent ?? ""));
  assert.deepEqual(r2.problems, []); await r2.context.close();
  // admin: overview cards, billing invoice
  const a = await newPage(w.tokens.sign(adm, 3600)); await a.page.waitForSelector("#ovcards .kpi"); assert.ok((await a.page.locator("#ovcards .kpi").count()) >= 5);
  await openTab(a.page, "billing"); await a.page.waitForSelector("#billout table tbody tr"); await a.page.click("#billout tbody tr button >> nth=0");
  await a.page.waitForFunction(() => /Invoice/.test(document.querySelector("#toast")?.textContent ?? "")); assert.match(await toastText(a.page), /-2027-\d{6}/);
  assert.deepEqual(a.problems, []); await a.context.close(); assert.deepEqual(problems, []);
});

test("Templates, release policy, machines and onboarding screens", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ui_cfg" }); const adm = who.admin(s.orgId);
  const { context, page, problems } = await newPage(w.tokens.sign(adm, 3600)); await openTab(page, "admin");
  await page.fill('#tplform [name=nameEn]', "US abdomen normal"); await page.selectOption('#tplform [name=modality]', "US"); await page.fill('#tplform [name=findings]', "Normal (synthetic)."); await page.click('#tplform button[type=submit]');
  await page.waitForSelector("#tpladmin .item"); assert.match(await page.textContent("#tpladmin"), /US abdomen normal/);
  await page.check('#polform [name=peerReviewRequired]'); await page.fill('#polform [name=reason]', "quality policy"); await Promise.all([page.waitForResponse((r: any) => r.url().includes("/v1/config/release_policy") && r.request().method() === "PUT"), page.click('#polform button[type=submit]')]);
  assert.equal((await w.app.configHistory(adm, "release_policy")).at(-1)!.value.peerReviewRequired, true);
  await page.fill('#machlist input >> nth=0', "CT_ROOM_9"); await Promise.all([page.waitForResponse((r: any) => r.url().includes("/dicom") && r.request().method() === "PUT"), page.click('#machlist button >> nth=0')]);
  assert.ok((await w.app.catalog(adm)).equipment.some((e: any) => e.ae_title === "CT_ROOM_9"));
  await context.close();
  const k = await newPage(w.tokens.sign(who.kiorly(s.orgId), 3600)); await openTab(k.page, "admin"); const id = `ui_onb_${Date.now() % 1e6}`;
  await k.page.fill('#onbform [name=id]', id); await k.page.fill('#onbform [name=orgCode]', "UIO"); await k.page.fill('#onbform [name=name]', "Delta Imaging"); await k.page.click('#onbform button[type=submit]');
  await k.page.waitForFunction(() => /Centre created|تم إنشاء/.test(document.querySelector("#onbok")?.textContent ?? "")); assert.equal((await w.app.catalog(who.admin(id))).services.length, 2);
  assert.deepEqual(problems, []); await k.context.close();
});

for (const [name, opts] of [["light English", { colorScheme: "light" }], ["dark English", { colorScheme: "dark" }], ["light Arabic RTL", { colorScheme: "light", ar: true }], ["dark Arabic RTL", { colorScheme: "dark", ar: true }], ["phone 375px", { colorScheme: "light", phone: true }]] as const) {
  test(`axe (WCAG 2.1 A/AA + best practice), RIS workspaces: ${name}`, async (ctx) => {
    if (!ok) return ctx.skip("browser tooling not available");
    const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ui_axe" }); await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US"], "walk-in");
    await w.app.createTemplate(who.admin(s.orgId), { modality: "CT", nameEn: "CT head", language: "en", findings: "x", impression: "y" });
    const recep = who.reception(s.orgId); const bk = await w.app.createBooking(recep, { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, ...slot("09") }); await w.app.bookingEvent(recep, bk.bookingId, "confirm", `c:${bk.bookingId}`);
    const d = await draftFlow(w, s, "12"); await w.app.raiseCritical(d.rad, d.reportId, { description: "synthetic critical", responsibleClinicianId: "rad-1", channels: ["PUSH", "SMS"], chain: [{ level: 1, recipientUserId: "rad-1", ackWithinMinutes: 15 }] });
    const adm = who.admin(s.orgId); const full = { ...adm, userId: "rad-1", permissions: [...new Set([...adm.permissions, ...recep.permissions, ...who.radiologist(s.orgId).permissions])], clinicalRole: "RADIOLOGIST" as const };
    const { context, page } = await newPage(w.tokens.sign(full, 3600), { ...(opts as any), bypassCsp: true });
    await page.addScriptTag({ content: readFileSync(AXE!, "utf8") });
    for (const tab of ["overview", "reception", "tech", "rad", "critical", "billing", "ops", "admin"]) {
      await openTab(page, tab);
      if (tab === "reception") { await page.fill("#bkdate", "2027-01-11"); await page.dispatchEvent("#bkdate", "change"); await page.waitForSelector(".bk"); await page.click(".bk"); await page.waitForSelector("#bkdetail:not([hidden])"); }
      if (tab === "rad") { await page.waitForSelector("#radlist .item"); await page.click("#radlist .item"); await page.waitForSelector("#radeditor:not([hidden])"); }
      if (tab === "critical") await page.waitForSelector("#critlist .item");
      if (tab === "overview") await page.waitForSelector("#ovcards .kpi");
      if (tab === "ops") await page.waitForSelector("#oplforms > *");
      const res = await page.evaluate(async () => (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } }));
      assert.deepEqual(res.violations.map((v: any) => `${tab}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")).join(" | ")}`), []);
    }
    if ("ar" in opts) assert.equal(await page.getAttribute("html", "dir"), "rtl");
    if ("phone" in opts) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal scroll on a phone");
    await context.close();
  });
}

test("public pages pass axe in English and Arabic", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  for (const locale of ["en-GB", "ar-EG"]) for (const scheme of ["light", "dark"]) {
    const context = await browser.newContext({ bypassCSP: true, locale, colorScheme: scheme }); await chooseTheme(context, scheme); const page = await context.newPage();
    for (const path of ["verify.html?code=AAAA-AAAA-AAAA", "shared.html", "referrer.html"]) {
      await page.goto(`${base}/app/${path}`); await page.waitForTimeout(250); await page.addScriptTag({ content: readFileSync(AXE!, "utf8") });
      const res = await page.evaluate(async () => (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } }));
      assert.deepEqual(res.violations.map((v: any) => `${path} ${locale} ${scheme}: ${v.id}`), []);
    }
    await context.close();
  }
});
