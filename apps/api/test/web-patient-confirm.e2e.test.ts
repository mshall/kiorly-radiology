// Staff browser: a phone + name + date-of-birth match is never reused without an explicit confirmation of the identity. Synthetic data only.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer as net } from "node:net";
import type { AddressInfo } from "node:net";
import { createWorld, buildSite, who, openTab } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

const here = new URL(".", import.meta.url).pathname; const req = createRequire(here);
let pw: any = null; try { pw = req("playwright"); } catch { try { pw = req(`${here}../../../../node_modules/playwright`); } catch { /* */ } }
let w: World; let server: ReturnType<typeof buildServer>; let base = ""; let browser: any; let S: Site; let token = ""; let ok = false;
before(async () => {
  if (!pw) { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  try { browser = await pw.chromium.launch(); } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("no browser"); return; }
  w = await createWorld(); server = buildServer(w.app, w.tokens); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "confirm" });
  token = w.tokens.sign(who.reception(S.orgId), 3600); ok = true;
});
after(async () => { await browser?.close(); server?.close(); await w?.close(); });

for (const lang of ["en", "ar"]) {
  test(`registration asks for confirmation before reusing a record (${lang})`, async (ctx) => {
    if (!ok) return ctx.skip("browser tooling not available");
    const phone = lang === "en" ? "+201055557001" : "+201055557002";
    const first = await w.app.registerPatient(who.reception(S.orgId), { fullName: "Salma Adel Nabil", sex: "F" as const, dob: "1990-02-03", phone });
    const context = await browser.newContext(); const page = await context.newPage();
    try {
      await page.addInitScript((t: string) => { sessionStorage.setItem("rm_token", t); }, token);
      await page.goto(`${base}/app/`); if (lang === "ar") await page.click("#lang");
      await openTab(page, "patients");
      await page.fill("#ptform [name=fullName]", "Salma Adel Nabil"); await page.fill("#ptform [name=dob]", "1990-02-03"); await page.fill("#ptform [name=phone]", phone);
      await page.selectOption("#ptform [name=sex]", "F");
      await page.click("#ptregister");
      await page.click("#ptmatches button.go");
      await page.waitForSelector("#confirmdialog[open]");
      await page.click("#cfno");
      assert.ok(!(await page.textContent("#ptstatus"))!.includes(first.patientKey), "declining reuses nothing");
      await page.click("#ptmatches button.go"); await page.click("#cfok");
      await page.waitForFunction((k: string) => document.querySelector("#ptstatus")!.textContent!.includes(k), first.patientKey);
      const n = await w.db.system(async (c) => (await c.query("select count(*)::int n from patients where org_id=$1 and full_name='Salma Adel Nabil' and patient_key=$2", [S.orgId, first.patientKey])).rows[0].n);
      assert.equal(n, 1);
    } finally { await context.close(); }
  });
}
