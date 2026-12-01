import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildSite, createWorld, iso, ok, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

let w: World; let dev: Server; let devBase = ""; let S: Site; let N: Site;
before(async () => {
  w = await createWorld(); dev = buildServer(w.app, w.tokens, { devLogin: true });
  await new Promise<void>((r) => dev.listen(0, "127.0.0.1", r)); devBase = `http://127.0.0.1:${(dev.address() as AddressInfo).port}`;
  S = await buildSite(w, { label: "mob" }); N = await buildSite(w, { label: "mob-off" });
  ok(await w.call(who.kiorly(N.orgId), "PUT", `/v1/admin/organizations/${N.orgId}/flags`, { flags: { "dental.enabled": false }, gateEvidence: {} }));
});
after(async () => { dev.closeAllConnections(); await new Promise((r) => dev.close(r)); await w.close(); });
const dcall = async (method: string, path: string, token?: string, body?: unknown) => { const res = await fetch(devBase + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: res.status, body: (await res.json()) as any }; };

test("mobile bootstrap: modules are on only with the master flag, the entitlements and the permission; all off otherwise", async () => {
  const on = ok(await w.call(who.assistant(S.orgId), "GET", "/v1/mobile/bootstrap"));
  assert.equal(on.product, "dental"); assert.equal(on.entitlement.enabled, true);
  assert.deepEqual(on.modules.filter((m: any) => m.enabled).map((m: any) => m.key), ["dental.schedule", "dental.patients", "dental.sterilization", "dental.workorders"]);
  assert.equal(on.flags["dental.enabled"], true);
  const dr = ok(await w.call(who.dentist(S.orgId), "GET", "/v1/mobile/bootstrap"));
  assert.deepEqual(dr.modules.filter((m: any) => m.enabled).map((m: any) => m.key), ["dental.schedule", "dental.patients"], "a dentist gets charting and the schedule but not sterilization, lab or front-desk modules");
  ok(await w.call(who.kiorly(S.orgId), "PUT", `/v1/admin/organizations/${S.orgId}/flags`, { flags: { "dental.staff_app": false } }));
  assert.ok(ok(await w.call(who.assistant(S.orgId), "GET", "/v1/mobile/bootstrap")).modules.every((m: any) => !m.enabled), "the staff app flag switches the module group off");
  ok(await w.call(who.kiorly(S.orgId), "PUT", `/v1/admin/organizations/${S.orgId}/flags`, { flags: { "dental.staff_app": true } }));
  const off = ok(await w.call(who.assistant(N.orgId), "GET", "/v1/mobile/bootstrap"));
  assert.equal(off.entitlement.enabled, false); assert.ok(off.modules.every((m: any) => !m.enabled));
  assert.equal((await w.call(undefined, "GET", "/v1/mobile/bootstrap")).status, 401);
  assert.equal((await w.call({ ...who.viewer(S.orgId), permissions: [] }, "GET", "/v1/mobile/bootstrap")).status, 403);
});

test("mobile work orders: compact list with no patient reference, lab permission required, other tenants invisible", async () => {
  const lab = who.assistant(S.orgId);
  ok(await w.call(lab, "POST", "/v1/work-orders", { workOrderId: "m1", patientRef: S.patient, vendor: { kind: "EXTERNAL", vendorId: "lab-9" }, impression: { kind: "PHYSICAL" }, dueAt: iso("09", "00", "2027-02-20"), items: [{ type: "CROWN", teeth: [16], material: "ZIRCONIA", shade: "A2" }] }));
  const l = ok(await w.call(lab, "GET", "/v1/mobile/work-orders"));
  assert.equal(l.length, 1); assert.equal(l[0].id, "m1"); assert.equal(l[0].state, "DRAFT"); assert.equal(l[0].vendorKind, "EXTERNAL"); assert.equal(l[0].items, 1);
  assert.ok(!JSON.stringify(l).includes(S.patient), "no patient reference on the phone list");
  assert.equal((await w.call(who.viewer(S.orgId), "GET", "/v1/mobile/work-orders")).status, 403);
  assert.deepEqual(ok(await w.call(who.assistant(N.orgId), "GET", "/v1/mobile/work-orders")), []);
});

test("dev login: only when started in development mode; mints a token limited to the role's permissions", async () => {
  assert.equal((await w.call(undefined, "POST", "/v1/auth/dev-login", { orgSlug: S.orgId, role: "assistant" }, { noKey: true })).status, 404, "not mounted without devLogin");
  assert.ok((await dcall("GET", "/v1/auth/dev-orgs")).body.orgs.some((o: any) => o.slug === S.orgId));
  assert.equal((await dcall("POST", "/v1/auth/dev-login", undefined, { orgSlug: S.orgId, role: "owner" })).status, 400);
  assert.equal((await dcall("POST", "/v1/auth/dev-login", undefined, { orgSlug: "nope", role: "assistant" })).status, 404);
  const lg = await dcall("POST", "/v1/auth/dev-login", undefined, { orgSlug: S.orgId, role: "assistant" });
  assert.equal(lg.status, 200);
  assert.equal((await dcall("GET", "/v1/mobile/work-orders", lg.body.token)).status, 200);
  const hy = await dcall("POST", "/v1/auth/dev-login", undefined, { orgSlug: S.orgId, role: "hygienist" });
  assert.equal((await dcall("GET", "/v1/mobile/work-orders", hy.body.token)).status, 403);
});
