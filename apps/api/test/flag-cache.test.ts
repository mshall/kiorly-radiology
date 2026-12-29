import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { signSnapshot, CONTROL_PLANE_PRODUCT_KEY_HEADER } from "@kiorly/contracts";
import { flagOn, featureOn } from "../src/pacs-integration.ts";
import { installFlagCache } from "../src/flag-snapshot-cache.ts";
import { createRadiologyFlagConsumer, flagCacheConfig } from "../src/radiology-flag-snapshot.factory.ts";

// Stage 1 of the marketplace/provider separation: last-known-good flag cache, including the control-plane-down drill. Offline: fake fetch, temp files, synthetic data.
const SECRET = "test-flags-secret-0123456789";
const LOCKED = "radiology.marketplace"; const ORDINARY = "radiology.queue";
const HOUR = 3_600_000; let dir = ""; let clock = 1_800_000_000_000;
// a stand-in transaction: the organisation's flags config (gate evidence recorded for the launch-locked flag)
const tx = { query: async () => ({ rows: [{ value: { enabled: [LOCKED], disabled: [], gateEvidence: { [LOCKED]: "GATE-synthetic" } } }] }) } as never;
const on = (k: string) => flagOn(tx, "org1", k);

function snap(version: number, o: { gate?: boolean; globalOff?: string[] } = {}) {
  const base = { product: "kiorly-radiology", version, generatedAt: "2026-12-19T10:00:00.000Z", flags: [
    { key: LOCKED, class: "LAUNCH_LOCKED", scopes: ["GLOBAL", "MARKET", "ORG"], dependsOn: [], launchLocked: true, gateSatisfied: o.gate ?? true, values: o.globalOff?.includes(LOCKED) ? { global: "OFF" } : {} },
    { key: ORDINARY, class: "MODULE", scopes: ["GLOBAL"], dependsOn: [], launchLocked: false, gateSatisfied: true, values: o.globalOff?.includes(ORDINARY) ? { global: "OFF" } : {} },
  ] };
  return { ...base, signature: signSnapshot(SECRET, base) };
}
const cfg = (over: Record<string, string> = {}) => flagCacheConfig(envOf(over), "kiorly-radiology")!;
const envOf = (over: Record<string, string> = {}) => ({ KIORLY_CONTROL_PLANE_URL: "http://cp.test", KIORLY_FLAGS_PRODUCT_KEY: "ff_radiology_test", KIORLY_FLAGS_SECRET: SECRET, KIORLY_FLAGS_CACHE_PATH: join(dir, "cache.json"), ...over });
const make = (c = cfg(), f?: typeof fetch) => createRadiologyFlagConsumer(c, envOf(), { now: () => clock, log: () => {}, ...(f ? { fetch: f } : {}) });
const json = (b: unknown, status = 200, h: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: h });
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "rm-flagcache-")); installFlagCache(null); });
afterEach(() => { installFlagCache(null); rmSync(dir, { recursive: true, force: true }); });

test("standalone (no control plane configured): no cache installed, flag evaluation is unchanged", async () => {
  assert.equal(flagCacheConfig({}, "kiorly-radiology"), null);
  assert.equal(flagCacheConfig({ KIORLY_FLAGS_URL: "http://origin.test" }, "kiorly-radiology"), null, "KIORLY_FLAGS_URL (reference feed origin) alone does not switch the cache on");
  assert.equal(await on(LOCKED), true); assert.equal(await featureOn(tx, "org1", ORDINARY), true);
  assert.throws(() => flagCacheConfig({ KIORLY_CONTROL_PLANE_URL: "http://cp.test" }, "kiorly-radiology"), /PRODUCT_KEY/);
});

test("cold start with no snapshot and no cache: launch-locked flags stay OFF, ordinary flags keep their value (never fail open)", async () => {
  const c = make(); await c.loadPersisted(); installFlagCache(c);
  assert.equal(c.cacheState(), "COLD"); assert.equal(await on(LOCKED), false); assert.equal(await featureOn(tx, "org1", ORDINARY), true);
});

test("control-plane-down drill: fetch, persist, restart, serve from the cache, expire launch-locked at the bound, recover", async () => {
  let down = false; let calls = 0; const seen: Record<string, string>[] = [];
  const fetchImpl = (async (_u: string, init: { headers: Record<string, string> }) => { calls++; seen.push(init.headers); if (down) throw new Error("ECONNREFUSED"); return json(snap(7), 200, { etag: '"v7"' }); }) as unknown as typeof fetch;
  const a = make(cfg(), fetchImpl); installFlagCache(a);
  assert.equal(await a.refresh(), true); assert.ok(seen[0]![CONTROL_PLANE_PRODUCT_KEY_HEADER] && seen[0]!["X-Kiorly-Signature"]);
  assert.equal(a.cacheState(), "FRESH"); assert.equal(await on(LOCKED), true); assert.ok(existsSync(join(dir, "cache.json")));
  down = true; clock += 2 * HOUR;
  const b = make(cfg(), fetchImpl); await b.loadPersisted(); installFlagCache(b);
  assert.equal(await b.refresh(), false); assert.equal(b.cacheState(), "STALE"); assert.equal(b.meta().version, 7);
  assert.equal(await on(LOCKED), true, "served from the cache while the control plane is down"); assert.equal(await featureOn(tx, "org1", ORDINARY), true); assert.ok(b.meta().servedStaleReads > 0);
  clock += 23 * HOUR;
  assert.equal(b.cacheState(), "EXPIRED"); assert.equal(await on(LOCKED), false); assert.equal(await featureOn(tx, "org1", ORDINARY), true);
  const unbounded = make(cfg({ KIORLY_FLAGS_MAX_STALE_MS: "0" }), fetchImpl); await unbounded.loadPersisted(); installFlagCache(unbounded);
  assert.equal(unbounded.cacheState(), "STALE"); assert.equal(await on(LOCKED), true);
  down = false; installFlagCache(b);
  assert.equal(await b.refresh(), true); assert.equal(b.cacheState(), "FRESH"); assert.equal(await on(LOCKED), true); assert.equal(b.meta().consecutiveFailures, 0); assert.ok(calls >= 3);
});

test("the snapshot only restricts: an unsatisfied gate and a global OFF turn flags off; it never turns a flag on", async () => {
  const c = make(cfg(), (async () => json(snap(2, { gate: false }))) as unknown as typeof fetch); installFlagCache(c); await c.refresh();
  assert.equal(await on(LOCKED), false, "gate not satisfied in the control plane");
  const d = make(cfg(), (async () => json(snap(3, { globalOff: [ORDINARY] }))) as unknown as typeof fetch); installFlagCache(d); await d.refresh();
  assert.equal(await on(LOCKED), true); assert.equal(await featureOn(tx, "org1", ORDINARY), false, "global OFF");
  const off = { query: async () => ({ rows: [{ value: { enabled: [], disabled: [ORDINARY], gateEvidence: {} } }] }) } as never;
  assert.equal(await featureOn(off, "org1", ORDINARY), false, "a flag the organisation switched off stays off");
});

test("a tampered cache file is ignored (cold) and a bad signature on the wire is rejected", async () => {
  writeFileSync(join(dir, "cache.json"), JSON.stringify({ schema: 1, fetchedAt: new Date(clock).toISOString(), etag: null, snapshot: { ...snap(5), version: 99 } }));
  const c = make(); await c.loadPersisted(); assert.equal(c.cacheState(), "COLD");
  const bad = make(cfg(), (async () => json({ ...snap(5), version: 6 })) as unknown as typeof fetch);
  assert.equal(await bad.refresh(), false); assert.match(bad.meta().lastError ?? "", /signature/);
});

test("304 confirms freshness; repeated failures open the poll breaker", async () => {
  let mode: "200" | "304" | "down" = "200";
  const f = (async (_u: string, init: { headers: Record<string, string> }) => { if (mode === "down") throw new Error("timeout"); if (mode === "304") { assert.equal(init.headers["If-None-Match"], '"v1"'); return new Response(null, { status: 304 }); } return json(snap(1), 200, { etag: '"v1"' }); }) as unknown as typeof fetch;
  const c = make(cfg(), f); await c.refresh(); mode = "304"; clock += 20 * 60_000; assert.equal(c.cacheState(), "STALE");
  assert.equal(await c.refresh(), true); assert.equal(c.cacheState(), "FRESH");
  mode = "down"; for (let i = 0; i < 3; i++) await c.refresh();
  assert.equal(c.meta().breakerOpen, true); assert.equal(c.meta().refreshFailed, 3);
});
