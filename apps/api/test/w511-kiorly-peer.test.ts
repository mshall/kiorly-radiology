// W511 D1 (Radiology): in production with no Kiorly host configured, no caller resolves a loopback host and nothing is sent (same pattern as Pharmacy PR 108 and Lab PR 81).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { KIORLY_DEV_HOST, kiorlyMarketplaceBase, kiorlyPassportBase, passportConn, publicApiBase } from "../src/kiorly-peer.ts";
import { marketplaceConfigured } from "../src/kiorly-connect.ts";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";

const prod = { RM_MODE: "production" };
test("marketplace host: production with nothing configured is null (no loopback); blank values count as nothing", () => {
  assert.equal(kiorlyMarketplaceBase(prod), null);
  assert.equal(kiorlyMarketplaceBase({ ...prod, KIORLY_BASE_URL: "  ", KIORLY_API_URL: "", KIORLY_MARKETPLACE_BASE_URL: " " }), null);
  assert.equal(marketplaceConfigured(prod), false);
});
test("marketplace host: non-production keeps the developer host; old names still work; the new name wins and alone is enough in production", () => {
  assert.equal(kiorlyMarketplaceBase({}), KIORLY_DEV_HOST);
  assert.equal(kiorlyMarketplaceBase({ RM_MODE: "simulated", KIORLY_BASE_URL: "" }), KIORLY_DEV_HOST);
  assert.equal(kiorlyMarketplaceBase({ ...prod, KIORLY_BASE_URL: "https://base.example/" }), "https://base.example");
  assert.equal(kiorlyMarketplaceBase({ ...prod, KIORLY_API_URL: "https://api.example/api/v1" }), "https://api.example");
  assert.equal(kiorlyMarketplaceBase({ ...prod, KIORLY_BASE_URL: "https://base.example", KIORLY_MARKETPLACE_BASE_URL: "https://mp.example/" }), "https://mp.example");
  assert.equal(marketplaceConfigured({ ...prod, KIORLY_MARKETPLACE_BASE_URL: "https://mp.example" }), true);
});
test("passport scan: no host means no connection (never a loopback); the new name wins over KIORLY_BASE_URL; credentials are still required", () => {
  const cred = { KIORLY_PARTNER_CLIENT_KEY: "k", KIORLY_PARTNER_CLIENT_SECRET: "s" };
  assert.equal(kiorlyPassportBase(prod), null); assert.equal(kiorlyPassportBase({}), null);
  assert.equal(passportConn({ ...prod, ...cred }), null);
  assert.deepEqual(passportConn({ ...prod, ...cred, KIORLY_BASE_URL: "https://base.example" }), { baseUrl: "https://base.example", clientKey: "k", clientSecret: "s" });
  assert.equal(passportConn({ ...prod, ...cred, KIORLY_BASE_URL: "https://base.example", KIORLY_PASSPORT_BASE_URL: "https://passport.example" })?.baseUrl, "https://passport.example");
  assert.equal(passportConn({ ...prod, KIORLY_PASSPORT_BASE_URL: "https://passport.example" }), null);
});
test("intake callback base: production never defaults to the local port (own public origin or nothing); non-production unchanged", () => {
  assert.equal(publicApiBase(prod), null);
  assert.equal(publicApiBase({ ...prod, RM_PUBLIC_BASE_URL: "https://rad.example/" }), "https://rad.example");
  assert.equal(publicApiBase({ ...prod, RM_PUBLIC_BASE_URL: "https://rad.example", PUBLIC_API_BASE_URL: "https://api.rad.example/" }), "https://api.rad.example");
  assert.equal(publicApiBase({}), "http://localhost:3300");
  assert.equal(publicApiBase({ PORT: "4601" }), "http://localhost:4601");
  assert.equal(publicApiBase({ RM_PUBLIC_BASE_URL: "https://rad.example" }), "http://localhost:3300");
});

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "w511" }); });
after(async () => { await w?.close(); });
const KEYS = ["RM_MODE", "KIORLY_BASE_URL", "KIORLY_API_URL", "KIORLY_MARKETPLACE_BASE_URL", "PUBLIC_API_BASE_URL", "RM_PUBLIC_BASE_URL", "INTEGRATION_KEK"] as const;
const realFetch = globalThis.fetch;
async function withEnv(set: Record<string, string | undefined>, f: (outbound: string[]) => Promise<void>) {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  const outbound: string[] = [];
  globalThis.fetch = (async (u: unknown) => { outbound.push(String(u)); throw new Error("network must not be reached"); }) as typeof fetch;
  try { for (const k of KEYS) { const v = set[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; } await f(outbound); }
  finally { globalThis.fetch = realFetch; for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
}
const KEK = "w511-test-integration-kek-0123456789abcdef";
const req = () => w.app.kiorlyConnectRequest(who.admin(S.orgId), {});
test("wiring: production, no Kiorly host: typed refusal, nothing sent", async () => {
  await withEnv({ RM_MODE: "production", INTEGRATION_KEK: KEK }, async (out) => { await rejectsCode(req(), "KIORLY_NOT_CONFIGURED"); assert.deepEqual(out, []); });
});
test("wiring: production, Marketplace host set but no own public origin: typed refusal before the request is built (was a loopback callback URL sent to Kiorly)", async () => {
  await withEnv({ RM_MODE: "production", INTEGRATION_KEK: KEK, KIORLY_BASE_URL: "https://kiorly.example" }, async (out) => { await rejectsCode(req(), "KIORLY_NOT_CONFIGURED"); assert.deepEqual(out, []); });
});
test("wiring: production with the new Marketplace name and the public origin: the guard lets the request through (it then stops on the connect steps)", async () => {
  await withEnv({ RM_MODE: "production", INTEGRATION_KEK: KEK, KIORLY_MARKETPLACE_BASE_URL: "https://mp.example", RM_PUBLIC_BASE_URL: "https://rad.example" }, async () => {
    await assert.rejects(req(), (e: { code?: string }) => e.code !== "KIORLY_NOT_CONFIGURED");
  });
});
