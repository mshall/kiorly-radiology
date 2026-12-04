// KVF shared survey page (web/survey.html, web/survey.js) in a real browser with axe (WCAG 2.2 A/AA + best practice), under a strict CSP, in Arabic and
// English, light and dark, phone width: an invalid link says so, a valid one shows the practice and questions, required questions are enforced, answers are
// sent once, a second visit to the link says it was answered. Skipped when Playwright or axe-core is missing (KX_REQUIRE_BROWSER=1 makes that a failure).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { handleSurveyRequest, issueSurveyToken } from "../src/index.ts";
import type { SurveyDefinition, SurveyPorts } from "../src/index.ts";

const here = new URL(".", import.meta.url).pathname; const req = createRequire(here);
const ROOT = join(here, "../../.."); const WEB = join(here, "../web"); const UI = join(ROOT, "apps/web/public");
const AXE = [process.env.AXE_CORE_PATH ?? "", join(ROOT, "node_modules/axe-core/axe.min.js"), join(ROOT, "../kiorex-platform/node_modules/axe-core/axe.min.js"), join(ROOT, "../../kiorex-platform/node_modules/axe-core/axe.min.js")].find((p) => p && existsSync(p));
let pw: any = null; try { pw = req("playwright"); } catch { try { pw = req(join(ROOT, "node_modules/playwright")); } catch { /* */ } }
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const SECRET = "page-test-secret-0123456789abcdef";
const SURVEY: SurveyDefinition = { surveyId: "post-visit", version: 1, orgRef: "org-a", lowScore: { nps: 6 }, questions: [
  { id: "nps", kind: "NPS", required: true, label: { en: "How likely are you to recommend us?", ar: "ما مدى احتمال أن توصي بنا؟" } },
  { id: "clean", kind: "YES_NO", required: false, label: { en: "Was the clinic clean?", ar: "هل كانت العيادة نظيفة؟" } },
  { id: "comment", kind: "TEXT", required: false, label: { en: "Anything to improve?", ar: "هل من شيء نحسّنه؟" } }] };
const answers = new Map<string, unknown>();
const ports: SurveyPorts = { async secret(o) { return o === "org-a" ? SECRET : null; }, async practiceName() { return { name: "Synthetic Dental", nameAr: "عيادة تجريبية" }; },
  async survey(o) { return o === "org-a" ? SURVEY : null; }, async answered(o, v) { return answers.has(`${o}:${v}`); }, async submit(o, v, _s, a) { answers.set(`${o}:${v}`, a); } };
const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", woff2: "font/woff2" };
const server = createServer(async (rq, rs) => {
  const url = new URL(rq.url ?? "/", "http://x");
  if (url.pathname.startsWith("/survey/v1/")) { let body = ""; for await (const ch of rq) body += ch; const out = await handleSurveyRequest({ method: rq.method ?? "GET", path: url.pathname.slice("/survey/v1".length), rawBody: body, now: new Date().toISOString() }, ports); rs.writeHead(out.status, { "content-type": "application/json" }); return rs.end(JSON.stringify(out.body)); }
  const name = url.pathname.replace(/^\/app\//, ""); const file = ["survey.html", "survey.js"].includes(name) ? join(WEB, name) : join(UI, name);
  if (!/^[a-z0-9/._-]+$/.test(name) || name.includes("..") || !existsSync(file)) { rs.writeHead(404); return rs.end(); }
  rs.writeHead(200, { "content-type": TYPES[name.split(".").pop()!] ?? "application/octet-stream", "content-security-policy": CSP, "x-content-type-options": "nosniff" }); rs.end(readFileSync(file));
});
let base = ""; let browser: any; let ready = false;
before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  if (!pw || !AXE) { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  try { browser = await pw.chromium.launch(); ready = true; } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("no browser"); }
});
after(async () => { await browser?.close(); server.close(); });
async function open(lang: "ar" | "en", scheme: "light" | "dark") {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 780 }, colorScheme: scheme }); const page = await ctx.newPage(); const problems: string[] = [];
  page.on("console", (m: any) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) problems.push(m.text()); }); page.on("pageerror", (e: Error) => problems.push(e.message));
  await page.addInitScript(([l, s]: string[]) => { try { localStorage.setItem("kiorly_lang", l!); localStorage.setItem("kiorly_theme", s!); } catch { /* */ } }, [lang, scheme]);
  return { ctx, page, problems };
}
const axe = async (page: any) => { await page.evaluate(readFileSync(AXE!, "utf8")); return page.evaluate(async () => (await (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } })).violations.map((v: any) => ({ id: v.id, n: v.nodes.length, sample: v.nodes[0]?.html?.slice(0, 140) }))); };
let visit = 0;

for (const lang of ["ar", "en"] as const) for (const scheme of ["light", "dark"] as const) {
  test(`survey page ${lang} ${scheme}: axe-clean, no CSP error, required question enforced, answered once`, async (ctx) => {
    if (!ready) return ctx.skip("browser tooling not available");
    const token = issueSurveyToken(SECRET, { orgRef: "org-a", visitRef: `v-${++visit}`, surveyId: "post-visit", surveyVersion: 1, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    const { ctx: bc, page, problems } = await open(lang, scheme);
    await page.goto(`${base}/app/survey.html#v1.bad.link`); await page.waitForFunction(() => (document.querySelector("#sv-status")?.textContent ?? "").length > 5 && !/…/.test(document.querySelector("#sv-status")!.textContent!));
    await page.goto(`${base}/app/survey.html#${token}`); await page.reload(); await page.waitForSelector("#sv-form:not([hidden]) fieldset");
    assert.equal(await page.evaluate(() => document.documentElement.dir), lang === "ar" ? "rtl" : "ltr");
    assert.match(await page.locator("#sv-practice").innerText(), lang === "ar" ? /عيادة تجريبية/ : /Synthetic Dental/);
    assert.deepEqual(await axe(page), [], "axe on the form");
    assert.equal(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1), true, "no horizontal scroll at phone width");
    await page.click("#sv-form button[type=submit]"); assert.notEqual(await page.locator("#er-nps").innerText(), "", "the required question says so"); assert.equal(answers.has(`org-a:v-${visit}`), false);
    await page.check('input[name="q-nps"][value="9"]'); await page.check('input[name="q-clean"][value="true"]'); await page.fill("#q-comment", "synthetic comment");
    await page.click("#sv-form button[type=submit]"); await page.waitForSelector("#sv-form[hidden]", { state: "attached" });
    assert.deepEqual(answers.get(`org-a:v-${visit}`), { nps: 9, clean: true, comment: "synthetic comment" });
    assert.deepEqual(await axe(page), [], "axe on the thank-you state");
    await page.reload(); await page.waitForFunction(() => (document.querySelector("#sv-status")?.textContent ?? "").length > 5 && !/…/.test(document.querySelector("#sv-status")!.textContent!));
    assert.equal(await page.locator("#sv-form").isHidden(), true, "a second visit to the link shows it was answered");
    assert.deepEqual(problems.filter((p) => !/status of 404/.test(p)), [], "no console error and no CSP violation (the deliberate invalid link answers 404)"); await bc.close();
  });
}
