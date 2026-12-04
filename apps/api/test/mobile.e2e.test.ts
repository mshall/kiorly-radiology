import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { rejectsCode, buildSite, createWorld, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

let w: World; let srv: Server; let off: Server; let base = ""; let offBase = ""; let S: Site;
before(async () => {
  w = await createWorld();
  srv = buildServer(w.app, w.tokens, { devLogin: true }); off = buildServer(w.app, w.tokens);
  await Promise.all([new Promise<void>((r) => srv.listen(0, r)), new Promise<void>((r) => off.listen(0, r))]);
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`; offBase = `http://127.0.0.1:${(off.address() as AddressInfo).port}`;
  S = await buildSite(w, { structure: "INTEGRATED_DEPARTMENT", connected: false, label: "mob" });
});
after(async () => { await new Promise((r) => srv.close(r)); await new Promise((r) => off.close(r)); await w.close(); });
const call = async (b: string, method: string, path: string, token?: string, body?: unknown) => { const res = await fetch(b + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: res.status, body: (await res.json()) as any }; };

test("mobile bootstrap: GA, the staff app is open with no configuration; modules follow the caller's permissions and the centre's own switches", async () => {
  const rad = w.tokens.sign(who.radiologist(S.orgId), 600);
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: [], gateEvidence: {} }, "mobile test: no explicit flags");
  const on = (await call(base, "GET", "/v1/mobile/bootstrap", rad)).body;
  assert.equal(on.entitlement.enabled, true, "the master switch is ON by default (GA)"); assert.equal(on.flags["radiology.enabled"], true);
  assert.deepEqual(on.modules.filter((m: any) => m.enabled).map((m: any) => m.key).sort(), ["radiology.critical", "radiology.reporting", "radiology.schedule", "radiology.technician"]);
  const rc = (await call(base, "GET", "/v1/mobile/bootstrap", w.tokens.sign(who.reception(S.orgId), 600))).body;
  assert.deepEqual(rc.modules.filter((m: any) => m.enabled).map((m: any) => m.key), ["radiology.schedule", "radiology.critical", "radiology.intake"], "reception: schedule, critical results and the referral inbox (ON by default)");
  assert.ok(!on.modules.find((m: any) => m.key === "radiology.intake").enabled, "a radiologist (no radiology.register) does not get the inbox");
  await w.app.setConfig(who.admin(S.orgId), "flags", { enabled: [], disabled: ["radiology.inbound_inbox"] }, "mobile test: the centre switches the inbox off");
  const rc2 = (await call(base, "GET", "/v1/mobile/bootstrap", w.tokens.sign(who.reception(S.orgId), 600))).body;
  assert.deepEqual(rc2.modules.filter((m: any) => m.enabled).map((m: any) => m.key), ["radiology.schedule", "radiology.critical"]);
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "flags", { enabled: [], disabled: ["radiology.enabled"] }, "no"), "INVALID_CONFIG");
  assert.equal((await call(base, "GET", "/v1/mobile/bootstrap")).status, 401);
  assert.equal((await call(base, "GET", "/v1/mobile/bootstrap", w.tokens.sign(who.doctor(S.orgId), 600))).status, 403, "no radiology.view, no bootstrap");
});

test("dev login: only when the server was started in development or simulated mode; unknown organisation or role is refused", async () => {
  assert.equal((await call(offBase, "POST", "/v1/auth/dev-login", undefined, { orgSlug: S.orgId, role: "technician" })).status, 404, "route does not exist in production mode");
  assert.equal((await call(offBase, "GET", "/v1/auth/dev-orgs")).status, 404);
  assert.ok((await call(base, "GET", "/v1/auth/dev-orgs")).body.orgs.some((o: any) => o.slug === S.orgId));
  assert.equal((await call(base, "POST", "/v1/auth/dev-login", undefined, { orgSlug: S.orgId, role: "owner" })).status, 400);
  assert.equal((await call(base, "POST", "/v1/auth/dev-login", undefined, { orgSlug: "nope", role: "technician" })).status, 404);
  const lg = await call(base, "POST", "/v1/auth/dev-login", undefined, { orgSlug: S.orgId, role: "technician" });
  assert.equal(lg.status, 200);
  assert.equal((await call(base, "GET", "/v1/worklists/technician", lg.body.token)).status, 200, "the minted token works on a clinical route");
  assert.equal((await call(base, "GET", "/v1/worklists/radiologist", lg.body.token)).status, 403, "and carries only the technician's permissions");
});
