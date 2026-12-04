import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createWorld, type World } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import { staffSignIn } from "../src/staff-signin.ts";

/** Kiorly Home opens Radiology at /app/?sso=passport: the page starts the Passport sign-in by itself (PKCE, client kiorly-radiology-web, scope with kx_org). */
const req = createRequire(new URL(".", import.meta.url).pathname);
let pw: any = null; for (const p of ["playwright", `${new URL("../../../node_modules/playwright", import.meta.url).pathname}`]) { try { pw = req(p); break; } catch { /* next */ } }
let w: World; let server: ReturnType<typeof buildServer>; let pp: Server; let base = ""; let ISS = ""; let browser: any; let ok = false;

before(async () => {
  if (!pw) { if (process.env.KX_REQUIRE_BROWSER) throw new Error("browser tooling missing"); return; }
  try { browser = await pw.chromium.launch(); } catch { if (process.env.KX_REQUIRE_BROWSER) throw new Error("no browser"); return; }
  pp = createServer((rq, rs) => { rs.setHeader("content-type", "application/json"); if (rq.url === "/.well-known/openid-configuration") return void rs.end(JSON.stringify({ authorization_endpoint: `${ISS}/auth`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` })); rs.statusCode = 404; rs.end("{}"); });
  await new Promise<void>((r) => pp.listen(0, "127.0.0.1", r)); ISS = `http://127.0.0.1:${(pp.address() as AddressInfo).port}`;
  w = await createWorld();
  server = buildServer(w.app, w.tokens, { devLogin: false, staff: staffSignIn(w.db, w.tokens, { RM_PASSPORT_ISSUER: ISS } as NodeJS.ProcessEnv) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; ok = true;
});
after(async () => { await browser?.close(); server?.close(); pp?.close(); await w?.close(); });

test("arriving from Kiorly Home with ?sso=passport goes straight to Passport with PKCE, the Radiology client and the kx_org scope", async (ctx) => {
  if (!ok) return ctx.skip("browser tooling not available");
  const page = await browser.newPage();
  let authUrl: URL | null = null;
  await page.route(`${ISS}/auth**`, (r: any) => { authUrl = new URL(r.request().url()); return r.fulfill({ status: 200, contentType: "text/html", body: "<title>passport</title>" }); });
  await page.goto(`${base}/app/?sso=passport&from=kiorly-home`);
  await page.waitForURL((u: URL) => u.toString().startsWith(`${ISS}/auth`), { timeout: 15_000 });
  const q = authUrl!.searchParams;
  assert.equal(q.get("client_id"), "kiorly-radiology-web"); assert.equal(q.get("response_type"), "code"); assert.equal(q.get("code_challenge_method"), "S256");
  assert.match(q.get("scope")!, /\bkx_org\b/); assert.equal(q.get("redirect_uri"), `${base}/app/`);
  // without the hint the page waits for the person to press the button
  const p2 = await browser.newPage(); await p2.goto(`${base}/app/`); await p2.waitForLoadState("networkidle");
  assert.ok(p2.url().startsWith(base)); assert.equal(await p2.isEnabled("#ppbtn"), true);
  await page.close(); await p2.close();
});
