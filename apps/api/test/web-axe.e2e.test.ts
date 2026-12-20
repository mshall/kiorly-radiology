import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { createServer as net } from "node:net";
import type { AddressInfo } from "node:net";
import { MockDrive, DEFAULT_POLICY, CHUNK_ALIGN } from "@kiorly/radiology-adapters";
import { createWorld, buildSite, who, openTab, chooseTheme } from "./helpers.ts";
import type { World } from "./helpers.ts";
import { pgSecretStore } from "../src/secret-store.ts";
import { buildServer } from "../src/http.ts";

/**
 * Real browser pass over the Integrations workspace: the Drive consent and OAuth round trip clicked through the UI against the mock Drive server,
 * strict CSP honoured (no violations), then axe-core (WCAG 2.1 A/AA + best practice) in light, dark, English, Arabic (RTL) and a 375px phone viewport.
 * Skipped when Playwright, a browser or axe-core is not installed (set KX_REQUIRE_BROWSER=1 to make that a failure).
 */
const here = new URL(".", import.meta.url).pathname;
const req = createRequire(here);
const find = (c: string[]) => c.find((p) => existsSync(p));
const AXE = find([process.env.AXE_CORE_PATH ?? "", `${here}../../../node_modules/axe-core/axe.min.js`, `${here}../../../../kiorly-lab/node_modules/axe-core/axe.min.js`, `${here}../../../../kiorly-marketplace/node_modules/axe-core/axe.min.js`].filter(Boolean));
let pw: any = null; try { pw = req("playwright"); } catch { try { pw = req(`${here}../../../../node_modules/playwright`); } catch { /* not installed */ } }
let w: World; let mock: MockDrive; let server: ReturnType<typeof buildServer>; let base = ""; let browser: any; let ok = false;
const env = { KX_SECRET_GOOGLE_CLIENT_ID: "mock-client", KX_SECRET_GOOGLE_CLIENT_SECRET: "mock-secret" };
const FLAGS = ["radiology.enabled", "radiology.pacs.dicomweb", "radiology.drive_sync"];

before(async () => {
  if (!pw || !AXE) { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  try { browser = await pw.chromium.launch(); } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("no browser"); return; }
  const free = await new Promise<number>((r) => { const s = net().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
  mock = new MockDrive(); const endpoints = await mock.start(); base = `http://127.0.0.1:${free}`;
  w = await createWorld((db) => ({ secrets: pgSecretStore(db, Buffer.alloc(32, 3).toString("base64"), env), pacsPolicy: { ...DEFAULT_POLICY, allowInsecureLoopback: true },
    drive: { mode: "mock", endpoints, redirectUri: `${base}/v1/integrations/drive/callback`, clientIdRef: "env:KX_SECRET_GOOGLE_CLIENT_ID", clientSecretRef: "env:KX_SECRET_GOOGLE_CLIENT_SECRET", chunkBytes: CHUNK_ALIGN } }));
  server = buildServer(w.app, w.tokens); await new Promise<void>((r) => server.listen(free, "127.0.0.1", r)); ok = true;
});
after(async () => { await browser?.close(); server?.close(); await w?.close(); await mock?.stop(); });

test("Integrations UI: consent gate, Drive OAuth round trip through the browser, status, disconnect; no CSP violation, no secret on screen", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ui" }); const adm = who.admin(s.orgId);
  await w.app.setConfig({ ...adm, role: "KIORLY_ADMIN" }, "flags", { enabled: FLAGS, gateEvidence: Object.fromEntries(FLAGS.map((f) => [f, "G"])) }, "t");
  const token = w.tokens.sign(adm, 3600);
  const context = await browser.newContext(); const page = await context.newPage(); const problems: string[] = [];
  page.on("console", (m: any) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) problems.push(m.text()); });
  page.on("pageerror", (e: Error) => problems.push(e.message));
  await page.addInitScript((t: string) => { try { sessionStorage.setItem("rm_token", t); } catch { /* */ } }, token);
  await page.goto(`${base}/app/`); await openTab(page, "integrations");
  await page.waitForSelector("#ixdrivestatus .tag");
  assert.match(await page.textContent("#ixdrivestatus"), /Not connected/); assert.match(await page.textContent("#ixdrivestatus"), /TEST MODE/);
  assert.equal(await page.isDisabled("#ixconnect"), true, "connect is blocked until consent is ticked");
  // store a secret through the UI: the value never comes back
  await page.fill('#ixsecretform [name=name]', "pacs-password"); await page.fill('#ixsecretform [name=value]', "ui-secret-value-123"); await page.click('#ixsecretform button[type=submit]');
  await page.waitForSelector("#ixsecrets .mono"); assert.ok(!(await page.content()).includes("ui-secret-value-123")); assert.equal(await page.inputValue('#ixsecretform [name=value]'), "");
  // save a PACS draft (disabled) through the UI
  await page.fill('#ixpacsform [name=baseUrl]', "https://pacs.clinic.example/dicom-web"); await page.fill('#ixpacsform [name=usernameRef]', "secret://pacs-user"); await page.fill('#ixpacsform [name=secretRef]', "secret://pacs-password");
  await page.click('#ixpacsform button[type=submit]'); await page.waitForFunction(() => document.querySelector("#ixmsg")?.textContent?.length! > 0);
  // Drive: tick consent, connect, the mock auto-consents and redirects back to /app/?drive=connected
  await page.check("#ixconsent"); await Promise.all([page.waitForURL(/\/app\//), page.click("#ixconnect")]);
  await page.waitForSelector("#ixdrivestatus .tag.ok"); await page.waitForFunction(() => /Connected/.test(document.querySelector("#ixdrivestatus")?.textContent ?? ""));
  assert.match(await page.textContent("#ixmsg"), /connected/i); assert.ok(!page.url().includes("code="), "no OAuth code is left in the address bar");
  await page.check("#ixauto"); await page.waitForFunction(() => /Saved/.test(document.querySelector("#ixmsg")?.textContent ?? ""));
  assert.equal((await w.app.driveStatus(adm)).settings.autoExportReports, true);
  // language switch re-renders dynamic text
  await page.click("#lang"); assert.equal(await page.getAttribute("html", "dir"), "rtl"); assert.match(await page.textContent("#ixdrivestatus"), /مرتبط/); await page.click("#lang");
  // disconnect through the UI
  await page.fill("#ixdriveoffform [name=reason]", "ui test"); await page.click('#ixdriveoffform button[type=submit]'); await page.waitForSelector("#confirmdialog[open]"); await page.click("#cfok");
  await page.waitForFunction(() => /Disconnected/.test(document.querySelector("#ixdrivestatus")?.textContent ?? ""));
  assert.equal((await w.app.driveStatus(adm)).state, "DISABLED");
  assert.deepEqual(problems, []);
  await context.close();
});

for (const [name, opts] of [["light English", { colorScheme: "light", ar: false }], ["dark English", { colorScheme: "dark", ar: false }], ["light Arabic RTL", { colorScheme: "light", ar: true }], ["dark Arabic RTL", { colorScheme: "dark", ar: true }], ["phone 375px", { colorScheme: "light", ar: false, phone: true }]] as const) {
  test(`axe (WCAG 2.1 A/AA + best practice), Integrations workspace: ${name}`, async (ctx) => {
    if (!ok) return ctx.skip("browser tooling not available");
    const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ax" }); const adm = who.admin(s.orgId);
    await w.app.setConfig({ ...adm, role: "KIORLY_ADMIN" }, "flags", { enabled: FLAGS, gateEvidence: Object.fromEntries(FLAGS.map((f) => [f, "G"])) }, "t");
    await w.app.putSecret(adm, "pacs-password", "x"); await w.app.setPacsConnection(adm, { config: { baseUrl: "https://pacs.clinic.example/dicom-web", auth: { type: "basic", usernameRef: "secret://pacs-password", passwordRef: "secret://pacs-password" } }, enabled: false });
    const token = w.tokens.sign(adm, 3600);
    const context = await browser.newContext({ bypassCSP: true, colorScheme: opts.colorScheme, viewport: "phone" in opts ? { width: 375, height: 812 } : { width: 1100, height: 900 } }); await chooseTheme(context, opts.colorScheme); const page = await context.newPage();
    await page.addInitScript((t: string) => { try { sessionStorage.setItem("rm_token", t); } catch { /* */ } }, token);
    await page.goto(`${base}/app/`); if (opts.ar) await page.click("#lang"); await openTab(page, "integrations"); await page.waitForSelector("#ixdrivestatus .tag");
    await page.addScriptTag({ content: readFileSync(AXE!, "utf8") });
    const res = await page.evaluate(async () => (window as any).axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } }));
    const bad = res.violations.map((v: any) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n: any) => n.target.join(" ")).join(" | ")}`);
    assert.deepEqual(bad, []);
    if (opts.ar) assert.equal(await page.getAttribute("html", "dir"), "rtl");
    if ("phone" in opts) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal scroll on a phone");
    await context.close();
  });
}
