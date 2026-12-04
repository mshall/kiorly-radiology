// Screenshot tool (not a test): sign-in screen and app shell, EN and AR, light and dark, on a private test database. Usage: node test/tools/shots.ts <outDir> <prefix>
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { buildServer } from "../../src/http.ts";
import { buildSite, createWorld, who } from "../helpers.ts";
const req = createRequire(import.meta.url); const here = new URL(".", import.meta.url).pathname;
let pw: any; try { pw = req("playwright"); } catch { pw = req(`${here}../../../../node_modules/playwright`); }
const [out, prefix] = [process.argv[2]!, process.argv[3] ?? "shot"]; mkdirSync(out, { recursive: true });
const w = await createWorld(); const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "shots" });
const server = buildServer(w.app, w.tokens); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const browser = await pw.chromium.launch(); const token = w.tokens.sign(who.admin(s.orgId), 3600);
try {
  for (const [lang, theme] of [["en", "light"], ["ar", "light"], ["en", "dark"]] as const) {
    for (const [view, signed] of [["signin", false], ["shell", true]] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }); const page = await ctx.newPage();
      await page.addInitScript(([l, t, tok]: string[]) => { try { localStorage.setItem("rm_lang", l!); localStorage.setItem("rm_theme", t!); if (tok) sessionStorage.setItem("rm_token", tok); } catch {} }, [lang, theme, signed ? token : ""]);
      await page.goto(`${base}/app/`); await page.waitForTimeout(700);
      await page.screenshot({ path: `${out}/${prefix}-${view}-${lang}-${theme}.png` }); await ctx.close();
    }
  }
} finally { await browser.close(); server.close(); await w.close(); }
console.log("done");
