// W454: Business-without-Marketplace. A production deployment with no Kiorly host configured says so (KIORLY_NOT_CONFIGURED) and sends nothing.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { marketplaceConfigured } from "../src/kiorly-connect.ts";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";

test("marketplaceConfigured: production with no host is not configured; an explicit host (either variable) or a non-production mode is", () => {
  assert.equal(marketplaceConfigured({ RM_MODE: "production" }), false);
  assert.equal(marketplaceConfigured({ RM_MODE: "production", KIORLY_BASE_URL: "  " }), false);
  assert.equal(marketplaceConfigured({ RM_MODE: "production", KIORLY_BASE_URL: "https://kiorly.example" }), true);
  assert.equal(marketplaceConfigured({ RM_MODE: "production", KIORLY_API_URL: "https://kiorly.example/api/v1" }), true);
  assert.equal(marketplaceConfigured({}), true);
  assert.equal(marketplaceConfigured({ RM_MODE: "simulated" }), true);
});

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "w454" }); });
after(async () => { await w?.close(); });
const KEYS = ["RM_MODE", "KIORLY_BASE_URL", "KIORLY_API_URL", "RM_PUBLIC_BASE_URL", "INTEGRATION_KEK"] as const;
async function withEnv(set: Record<string, string | undefined>, f: () => Promise<void>) {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  try { for (const k of KEYS) { const v = set[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; } await f(); }
  finally { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
}
const KEK = "w454-test-integration-kek-0123456789abcdef";

test("production, no Kiorly host: the connection request is refused before anything is read or sent", async () => {
  await withEnv({ RM_MODE: "production", INTEGRATION_KEK: KEK }, async () => {
    await rejectsCode(w.app.kiorlyConnectRequest(who.admin(S.orgId), {}), "KIORLY_NOT_CONFIGURED");
  });
});
test("production with a host configured: the guard lets the request through (it then stops on the connect steps, not on KIORLY_NOT_CONFIGURED)", async () => {
  await withEnv({ RM_MODE: "production", INTEGRATION_KEK: KEK, KIORLY_BASE_URL: "http://127.0.0.1:9", RM_PUBLIC_BASE_URL: "https://rad.example" }, async () => {
    await assert.rejects(w.app.kiorlyConnectRequest(who.admin(S.orgId), {}), (e: { code?: string }) => e.code !== "KIORLY_NOT_CONFIGURED");
  });
});
