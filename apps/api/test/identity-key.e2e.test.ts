import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createWorld } from "./helpers.ts";
import type { World } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import { identityFeatureEnabled, identityKeyUsable } from "../src/patient-identity.ts";

/** RM_IDENTITY_KEY safe boot: a missing key in production switches the identity routes off (503) and never stops the service. Values are never read or printed. */
let w: World; let off: Server; let on: Server; let offBase: string; let onBase: string;
const listen = async (s: Server) => { await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); return `http://127.0.0.1:${(s.address() as AddressInfo).port}`; };
before(async () => {
  w = await createWorld();
  off = buildServer(w.app, w.tokens, { identityEnabled: false }); on = buildServer(w.app, w.tokens);
  offBase = await listen(off); onBase = await listen(on);
});
after(async () => { await Promise.all([off, on].map((s) => new Promise((r) => s.close(r)))); await w.close(); });
const post = async (base: string, path: string) => { const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); return { status: r.status, body: (await r.json()) as any }; };

test("production without a usable RM_IDENTITY_KEY disables identity; everywhere else it stays on", () => {
  assert.equal(identityKeyUsable(undefined), false); assert.equal(identityKeyUsable("short"), false); assert.equal(identityKeyUsable("x".repeat(16)), true);
  assert.equal(identityFeatureEnabled({ NODE_ENV: "production" }), false);
  assert.equal(identityFeatureEnabled({ NODE_ENV: "production", RM_IDENTITY_KEY: "x".repeat(15) }), false);
  assert.equal(identityFeatureEnabled({ NODE_ENV: "production", RM_IDENTITY_KEY: "x".repeat(16) }), true);
  assert.equal(identityFeatureEnabled({}), true); assert.equal(identityFeatureEnabled({ NODE_ENV: "development" }), true);
});

test("identity routes answer 503 IDENTITY_NOT_CONFIGURED when switched off; other routes are unaffected", async () => {
  for (const path of ["/v1/patients/identity/match", "/v1/patients/identity/passport/redeem", "/v1/patients/identity/passport/confirm"]) {
    const r = await post(offBase, path); assert.equal(r.status, 503, path); assert.equal(r.body.error, "IDENTITY_NOT_CONFIGURED");
  }
  assert.equal((await fetch(offBase + "/healthz")).status, 200, "the service keeps running");
  assert.equal((await post(offBase, "/v1/patients")).status, 401, "basic patient registration is still reachable (auth decides)");
  assert.equal((await post(onBase, "/v1/patients/identity/match")).status, 401, "switched on: the normal auth path");
});
