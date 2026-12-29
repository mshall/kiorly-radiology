import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { signSnapshot } from "@kiorly/contracts";
import { featureOn } from "../src/pacs-integration.ts";
import { installFlagCache } from "../src/flag-snapshot-cache.ts";
import { createRadiologyFlagConsumer, flagCacheConfig } from "../src/radiology-flag-snapshot.factory.ts";

// V20.2 section 11 (founder policy): a flag an administrator switched OFF never turns back ON by itself during an outage, on expiry, or from an older snapshot.
// Offline: fake fetch, temp files, synthetic data.
const SECRET = "test-flags-secret-0123456789";
const ORDINARY = "radiology.queue";
const HOUR = 3_600_000; let dir = ""; let clock = 1_800_000_000_000;
const tx = { query: async () => ({ rows: [{ value: { enabled: [], disabled: [], gateEvidence: {} } }] }) } as never;
const snap = (version: number, off: boolean, expiresAt?: string) => {
  const base = { product: "kiorly-radiology", version, generatedAt: "2026-12-25T10:00:00.000Z", flags: [
    { key: ORDINARY, class: "MODULE", scopes: ["GLOBAL"], dependsOn: [], launchLocked: false, gateSatisfied: true, values: off ? { global: "OFF" } : {}, ...(expiresAt ? { expiresAt } : {}) },
  ] };
  return { ...base, signature: signSnapshot(SECRET, base) };
};
const envOf = (over: Record<string, string> = {}) => ({ KIORLY_CONTROL_PLANE_URL: "http://cp.test", KIORLY_FLAGS_PRODUCT_KEY: "ff_radiology_test", KIORLY_FLAGS_SECRET: SECRET, KIORLY_FLAGS_CACHE_PATH: join(dir, "cache.json"), ...over });
const cfg = (over: Record<string, string> = {}) => flagCacheConfig(envOf(over), "kiorly-radiology")!;
const mk = (c: ReturnType<typeof cfg>, rt: Parameters<typeof createRadiologyFlagConsumer>[2]) => createRadiologyFlagConsumer(c, envOf(), rt);
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "rm-flagmono-")); installFlagCache(null); });
afterEach(() => { installFlagCache(null); rmSync(dir, { recursive: true, force: true }); });

test("an OFF whose expiresAt has passed stays OFF while the control plane is down, and is lifted only by a newer verified snapshot", async () => {
  let body = snap(5, true, new Date(clock + HOUR).toISOString()); let down = false;
  const c = mk(cfg(), { now: () => clock, log: () => {}, fetch: (async () => { if (down) throw new Error("down"); return json(body); }) as unknown as typeof fetch });
  installFlagCache(c); assert.equal(await c.refresh(), true);
  assert.equal(await featureOn(tx, "org1", ORDINARY), false);
  down = true; clock += 3 * HOUR; // expiry lapsed, origin unreachable
  assert.equal(await c.refresh(), false); assert.equal(await featureOn(tx, "org1", ORDINARY), false, "no silent re-enable on this process's clock");
  body = snap(6, false); down = false; // the origin sweep lifted the OFF and bumped the version
  assert.equal(await c.refresh(), true); assert.equal(await featureOn(tx, "org1", ORDINARY), true);
});

test("a validly signed OLDER snapshot is refused (anti-rollback): the OFF stays, the counter moves, the last good copy is kept", async () => {
  let body = snap(8, true);
  const c = mk(cfg(), { now: () => clock, log: () => {}, fetch: (async () => json(body)) as unknown as typeof fetch });
  installFlagCache(c); assert.equal(await c.refresh(), true);
  body = snap(7, false); // older, correctly signed, would re-enable the flag
  assert.equal(await c.refresh(), false); assert.match(c.meta().lastError ?? "", /anti-rollback/);
  assert.equal(c.meta().version, 8); assert.equal(c.meta().rejectedRollback, 1); assert.equal(await featureOn(tx, "org1", ORDINARY), false);
  body = snap(8, true); assert.equal(await c.refresh(), true, "an equal version is idempotent");
});

test("rollback protection survives a restart (the version comes from the verified cache file)", async () => {
  const a = mk(cfg(), { now: () => clock, log: () => {}, fetch: (async () => json(snap(9, true))) as unknown as typeof fetch });
  assert.equal(await a.refresh(), true);
  const b = mk(cfg(), { now: () => clock, log: () => {}, fetch: (async () => json(snap(4, false))) as unknown as typeof fetch });
  await b.loadPersisted(); installFlagCache(b);
  assert.equal(await b.refresh(), false); assert.equal(b.meta().version, 9); assert.equal(await featureOn(tx, "org1", ORDINARY), false);
});

test("the operator override KIORLY_FLAGS_ACCEPT_VERSION_RESET=<product> accepts a lower version (deliberate reset of the origin counter)", async () => {
  let body = snap(8, true);
  const c = mk(cfg({ KIORLY_FLAGS_ACCEPT_VERSION_RESET: "kiorly-radiology" }), { now: () => clock, log: () => {}, fetch: (async () => json(body)) as unknown as typeof fetch });
  installFlagCache(c); assert.equal(await c.refresh(), true);
  body = snap(1, false); assert.equal(await c.refresh(), true); assert.equal(c.meta().version, 1);
  const other = flagCacheConfig({ KIORLY_CONTROL_PLANE_URL: "http://cp.test", KIORLY_FLAGS_PRODUCT_KEY: "k", KIORLY_FLAGS_SECRET: SECRET, KIORLY_FLAGS_ACCEPT_VERSION_RESET: "some-other-product" }, "kiorly-radiology")!;
  assert.equal(other.acceptVersionReset, false);
});
