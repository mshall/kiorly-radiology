// UI review screenshots of the Kiorly staff web apps on a LOCAL simulated stack (dev sign-in, synthetic demo data). Never a shared or live environment.
//   node scripts/ui-review/capture.mjs <label> [dental|radiology]   (DENTAL_URL default http://localhost:4981, RADIOLOGY_URL default http://localhost:4982)
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";
const label = process.argv[2] ?? "after"; const only = process.argv[3];
const out = path.resolve(import.meta.dirname, "out", label); mkdirSync(out, { recursive: true });
const D = process.env.DENTAL_URL ?? "http://localhost:4981", R = process.env.RADIOLOGY_URL ?? "http://localhost:4982";
const VP = { desktop: { width: 1366, height: 860 }, phone: { width: 390, height: 844 } };
const DV = ["today", "patients", "schedule", "recalls", "billing"]; const RV = ["overview", "reception", "patients", "schedule", "tech", "rad", "critical", "billing", "admin", "integrations"];
const b = await chromium.launch();
for (const theme of ["light", "dark"]) for (const [vp, size] of Object.entries(VP)) for (const lang of ["en", "ar"]) {
  if (lang === "ar" && theme === "dark") continue;
  if (only !== "radiology") {
    const ctx = await b.newContext({ viewport: size, deviceScaleFactor: 1 }); const p = await ctx.newPage();
    await p.addInitScript(([th, lg]) => { localStorage.setItem("kd_theme", th); localStorage.setItem("kd_lang", lg); }, [theme, lang]);
    await p.goto(`${D}/app/`); await p.waitForTimeout(700); await p.screenshot({ path: `${out}/dental-${theme}-${vp}-${lang}-0-login.png`, fullPage: true });
    const tok = await (await fetch(`${D}/v1/auth/dev-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ orgSlug: "demo-dental", role: "dentist" }) })).json();
    await p.evaluate((t) => sessionStorage.setItem("kd_token", t), tok.token);
    for (const [i, v] of DV.entries()) { await p.goto(`${D}/app/#/${v}`); await p.reload(); await p.waitForTimeout(900); await p.screenshot({ path: `${out}/dental-${theme}-${vp}-${lang}-${i + 1}-${v}.png`, fullPage: true }); }
    await p.goto(`${D}/app/#/patients`); await p.waitForTimeout(900);
    const pt = await p.locator('a[href^="#/patients/"]').first().getAttribute("href").catch(() => null);
    if (pt) for (const tb of ["overview", "chart", "plans"]) { await p.goto(`${D}/app/${pt}/${tb}`); await p.waitForTimeout(1300); await p.screenshot({ path: `${out}/dental-${theme}-${vp}-${lang}-9-patient-${tb}.png`, fullPage: true }); }
    await ctx.close();
  }
  if (only !== "dental") {
    const ctx = await b.newContext({ viewport: size, deviceScaleFactor: 1 }); const p = await ctx.newPage();
    await p.addInitScript(([th, lg]) => { localStorage.setItem("rm_theme", th); localStorage.setItem("rm_lang", lg); }, [theme, lang]);
    await p.goto(`${R}/app/`); await p.waitForTimeout(700); await p.screenshot({ path: `${out}/radiology-${theme}-${vp}-${lang}-0-login.png`, fullPage: true });
    const tok = await (await fetch(`${R}/v1/auth/dev-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ orgSlug: "demo-imaging", role: "admin" }) })).json();
    await p.evaluate((t) => sessionStorage.setItem("rm_token", t), tok.token);
    await p.reload(); await p.waitForTimeout(900);
    for (const [i, v] of RV.entries()) { await p.evaluate((x) => document.querySelector(`[data-tab="${x}"]`)?.click(), v); await p.waitForTimeout(900); await p.screenshot({ path: `${out}/radiology-${theme}-${vp}-${lang}-${String(i + 1).padStart(2, "0")}-${v}.png`, fullPage: true }); }
    await ctx.close();
  }
}
await b.close(); console.log("screenshots in", out);
