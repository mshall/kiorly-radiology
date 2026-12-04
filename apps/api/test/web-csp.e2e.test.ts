import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer as net } from "node:net";
import type { AddressInfo } from "node:net";
import { createWorld, type World } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

/** Kiorly Pay threat 5 in a real browser: the Radiology app (billing and online payments live in it) runs under its strict policy, and injected code never runs. KX_REQUIRE_BROWSER=1 makes missing tooling a failure. */
const req = createRequire(new URL(".", import.meta.url).pathname);
let pw: any = null; for (const p of ["playwright", `${new URL("../../../../node_modules/playwright", import.meta.url).pathname}`]) { try { pw = req(p); break; } catch { /* next */ } }
let w: World; let server: ReturnType<typeof buildServer>; let base = ""; let browser: any; let ok = false;

before(async () => {
  if (!pw) { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  try { browser = await pw.chromium.launch(); } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("no browser"); return; }
  const free = await new Promise<number>((r) => { const s = net().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
  w = await createWorld(); server = buildServer(w.app, w.tokens); await new Promise<void>((r) => server.listen(free, "127.0.0.1", r)); base = `http://127.0.0.1:${free}`; ok = true;
});
after(async () => { await browser?.close(); server?.close(); await w?.close(); });

test("checkout integrity: strict policy header, zero violations on load, scripts from this origin only; injected script, inline script and inline handler blocked", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const page = await browser.newPage(); const violations: string[] = []; const origins = new Set<string>();
  page.on("console", (m: any) => { if (/Content Security Policy/i.test(m.text())) violations.push(m.text()); });
  page.on("request", (r: any) => { if (r.resourceType() === "script") origins.add(new URL(r.url()).origin); });
  const res = await page.goto(`${base}/app/`); await page.waitForLoadState("networkidle");
  assert.match(res.headers()["content-security-policy"], /script-src 'self';/);
  assert.deepEqual(violations, []); assert.deepEqual([...origins], [base]);
  const ran = await page.evaluate(async () => {
    (window as any).kx = [];
    const ext = document.createElement("script"); ext.src = "https://cdn.evil.example/x.js"; document.head.append(ext);
    const inl = document.createElement("script"); inl.textContent = "window.kx.push('inline')"; document.head.append(inl);
    const div = document.createElement("div"); div.setAttribute("onclick", "window.kx.push('handler')"); document.body.append(div); div.click();
    await new Promise((r) => setTimeout(r, 300)); return (window as any).kx;
  });
  assert.deepEqual(ran, []);
  await page.close();
});
