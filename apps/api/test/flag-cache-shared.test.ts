import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { signSnapshot } from "@kiorly/contracts";
import { installFlagCache, flagBlockedByControlPlane, flagCacheMeta } from "../src/flag-snapshot-cache.ts";
import { createRadiologyFlagConsumer, flagCacheConfig, flagCachePath, LegacyRadiologyFlagFileStore } from "../src/radiology-flag-snapshot.factory.ts";

// W221: Radiology consumes the shared signed flag snapshot consumer (`@kiorly/flag-snapshot`, slim pack). These tests pin what is Radiology's own: the settings that keep the old
// decisions, the unchanged cache file format, and the shared module's fail-closed behaviours (D-PHA style) as they apply here. Offline: fake fetch, temp files, synthetic data.
const SECRET = "test-flags-secret-0123456789";
const LOCKED = "radiology.marketplace"; const ORDINARY = "radiology.queue";
const HOUR = 3_600_000; let dir = ""; let clock = 1_800_000_000_000;
const sign = (b: Record<string, unknown>, secret = SECRET) => ({ ...b, signature: signSnapshot(secret, b) });
const flags = (o: { gate?: boolean; off?: string[]; expiresAt?: string } = {}) => [
  { key: LOCKED, class: "LAUNCH_LOCKED", scopes: ["GLOBAL"], dependsOn: [], launchLocked: true, gateSatisfied: o.gate ?? true, values: o.off?.includes(LOCKED) ? { global: "OFF" } : {} },
  { key: ORDINARY, class: "MODULE", scopes: ["GLOBAL"], dependsOn: [], launchLocked: false, gateSatisfied: true, values: o.off?.includes(ORDINARY) ? { global: "OFF" } : {}, ...(o.expiresAt ? { expiresAt: o.expiresAt } : {}) },
];
const snap = (version: number, o: Parameters<typeof flags>[0] = {}, product = "kiorly-radiology", secret = SECRET) => sign({ product, version, generatedAt: "2026-12-26T10:00:00.000Z", flags: flags(o) }, secret);
const envOf = (over: Record<string, string> = {}) => ({ KIORLY_CONTROL_PLANE_URL: "http://cp.test", KIORLY_FLAGS_PRODUCT_KEY: "ff_radiology_test", KIORLY_FLAGS_SECRET: SECRET, KIORLY_FLAGS_CACHE_PATH: join(dir, "cache.json"), ...over });
const mk = (over: Record<string, string> = {}, fetchImpl?: typeof fetch) => createRadiologyFlagConsumer(flagCacheConfig(envOf(over), "kiorly-radiology")!, envOf(over), { now: () => clock, log: () => {}, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
const file = (snapshot: unknown, fetchedAt = new Date(clock).toISOString(), etag: string | null = '"v7"') => JSON.stringify({ schema: 1, fetchedAt, etag, snapshot });
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "rm-flagshared-")); installFlagCache(null); });
afterEach(() => { installFlagCache(null); rmSync(dir, { recursive: true, force: true }); });

test("the cache file keeps its path and format: a literal old-format record loads (FRESH, version, ETag) and the next poll sends its ETag", async () => {
  // a literal record exactly as the product's own previous cache wrote it: { schema: 1, fetchedAt, etag, snapshot }
  writeFileSync(join(dir, "cache.json"), file(snap(7)));
  const seen: Record<string, string>[] = [];
  const c = mk({}, (async (_u: string, init: { headers: Record<string, string> }) => { seen.push(init.headers); return new Response(null, { status: 304 }); }) as unknown as typeof fetch);
  assert.equal(await c.loadPersisted(), true); installFlagCache(c);
  assert.equal(c.cacheState(), "FRESH"); assert.equal(c.meta().version, 7); assert.equal(c.meta().restored, 1);
  assert.equal(await c.refresh(), true); assert.equal(seen[0]!["If-None-Match"], '"v7"');
  assert.equal(flagCachePath({ KIORLY_FLAGS_CACHE_PATH: " /data/flags.json " }, "kiorly-radiology"), "/data/flags.json");
  assert.equal(flagCachePath({}, "kiorly-radiology"), join(tmpdir(), "kiorly-flags-cache-kiorly-radiology.json"), "default path unchanged");
});

test("what the shared consumer writes is still the old format (a rollback of this release reads it): same keys, mode 0600, no temp file left", async () => {
  const c = mk({}, (async () => new Response(JSON.stringify(snap(3)), { status: 200, headers: { etag: '"v3"' } })) as unknown as typeof fetch);
  assert.equal(await c.refresh(), true);
  const written = JSON.parse(readFileSync(join(dir, "cache.json"), "utf8"));
  assert.deepEqual(Object.keys(written).sort(), ["etag", "fetchedAt", "schema", "snapshot"]);
  assert.equal(written.schema, 1); assert.equal(written.etag, '"v3"'); assert.equal(written.fetchedAt, new Date(clock).toISOString()); assert.deepEqual(written.snapshot, snap(3));
  assert.equal(statSync(join(dir, "cache.json")).mode & 0o777, 0o600); assert.deepEqual(readdirSync(dir), ["cache.json"]);
});

test("an unreadable, wrong-schema or foreign-product cache file is ignored (COLD), never trusted", async () => {
  for (const [label, body] of [["not json", "{nope"], ["wrong schema", file(snap(5)).replace('"schema":1', '"schema":2')], ["another product", file(snap(5, {}, "kiorly-dental"))], ["wrong secret", file(snap(5, {}, "kiorly-radiology", "some-other-secret-0123456789"))], ["no snapshot", JSON.stringify({ schema: 1, fetchedAt: new Date(clock).toISOString(), etag: null })]] as const) {
    writeFileSync(join(dir, "cache.json"), body);
    const c = mk(); assert.equal(await c.loadPersisted(), false, label); assert.equal(c.cacheState(), "COLD", label);
    installFlagCache(c); assert.equal(flagBlockedByControlPlane(LOCKED, true), true, `${label}: launch-locked stays OFF`); assert.equal(flagBlockedByControlPlane(ORDINARY, false), false, `${label}: ordinary flag keeps its value`);
  }
  assert.deepEqual(await new LegacyRadiologyFlagFileStore(join(dir, "missing.json"), "kiorly-radiology").load(), null);
});

test("settings are pinned: no environment variable can lift an expired OFF, extend the bound for satisfied launch-locked flags, or add break-glass keys", async () => {
  const wide = { KIORLY_FLAGS_HOLD_EXPIRED_OFF: "0", KIORLY_FLAGS_GATE_SATISFIED_MAX_STALE_MS: String(72 * HOUR), KIORLY_FLAGS_LOCAL_OFF: ORDINARY, KIORLY_FLAGS_MAX_STALE_MS: String(HOUR) };
  const cfg = flagCacheConfig(envOf(wide), "kiorly-radiology")!;
  assert.equal(cfg.expiredOffHold, "always"); assert.equal(cfg.gateSatisfiedMaxStaleMs, null); assert.equal(cfg.localOff.size, 0);
  assert.equal(cfg.strictShape, false); assert.equal(cfg.backoff, "breaker"); assert.equal(cfg.maxStaleMs, HOUR, "the documented bound variable still works");
  writeFileSync(join(dir, "cache.json"), file(snap(7, { gate: true })));
  const c = mk(wide); await c.loadPersisted(); installFlagCache(c);
  assert.equal(c.cacheState(), "FRESH"); assert.equal(flagBlockedByControlPlane(ORDINARY, false), false, "KIORLY_FLAGS_LOCAL_OFF is not read here");
  clock += 2 * HOUR;
  assert.equal(c.cacheState(), "EXPIRED"); assert.equal(flagBlockedByControlPlane(LOCKED, true), true, "a satisfied launch-locked flag is NOT kept open past the bound");
  assert.equal(flagBlockedByControlPlane(ORDINARY, false), false, "ordinary flags keep their last value when expired");
});

test("sticky OFF (D-PHA-2): an OFF whose expiresAt had already passed at the last confirmation is held, not lifted on this clock", async () => {
  const past = new Date(clock - HOUR).toISOString();
  writeFileSync(join(dir, "cache.json"), file(snap(9, { off: [ORDINARY], expiresAt: past })));
  const c = mk({ KIORLY_FLAGS_HOLD_EXPIRED_OFF: "0" }); await c.loadPersisted(); installFlagCache(c);
  assert.equal(c.cacheState(), "FRESH"); assert.equal(flagBlockedByControlPlane(ORDINARY, false), true);
});

test("a persisted copy cannot be trusted without the secret (D-PHA-1): a control plane without credentials refuses to start instead of reading an unverified cache", () => {
  assert.throws(() => flagCacheConfig({ KIORLY_CONTROL_PLANE_URL: "http://cp.test", KIORLY_FLAGS_PRODUCT_KEY: "k" }, "kiorly-radiology"), /KIORLY_FLAGS_SECRET/);
  assert.throws(() => flagCacheConfig({ KIORLY_CONTROL_PLANE_URL: "http://cp.test", KIORLY_FLAGS_SECRET: SECRET }, "kiorly-radiology"), /KIORLY_FLAGS_PRODUCT_KEY/);
  assert.equal(flagCacheConfig({ KIORLY_FLAGS_URL: "http://origin.test", KIORLY_FLAGS_PRODUCT_KEY: "k" }, "kiorly-radiology"), null, "KIORLY_FLAGS_URL alone stays standalone");
  assert.equal(flagCacheConfig({ KIORLY_CONTROL_PLANE_URL: "   " }, "kiorly-radiology"), null);
});

test("a market OFF is applied (KIORLY_FLAGS_MARKET) and a per-organisation OFF is not (blocks() is restriction-only, global and market)", async () => {
  const body = sign({ product: "kiorly-radiology", version: 4, generatedAt: "2026-12-26T10:00:00.000Z", flags: [
    { key: ORDINARY, class: "MODULE", scopes: ["GLOBAL", "MARKET", "ORG"], dependsOn: [], launchLocked: false, gateSatisfied: true, values: { markets: { eg: "OFF" }, orgs: { org1: "OFF" } } }] });
  writeFileSync(join(dir, "cache.json"), file(body));
  const eg = mk({ KIORLY_FLAGS_MARKET: "eg" }); await eg.loadPersisted(); installFlagCache(eg); assert.equal(flagBlockedByControlPlane(ORDINARY, false), true);
  const ae = mk({ KIORLY_FLAGS_MARKET: "ae" }); await ae.loadPersisted(); installFlagCache(ae); assert.equal(flagBlockedByControlPlane(ORDINARY, false), false, "other market and org OFF do not block here");
});

test("the metrics and ops read keep the names this product always exposed (state, ageSeconds, refreshFailed, consecutiveFailures, servedStaleReads) as a superset of the shared meta", async () => {
  assert.equal(flagCacheMeta(), null, "standalone: nothing installed");
  writeFileSync(join(dir, "cache.json"), file(snap(2)));
  const c = mk(); await c.loadPersisted(); installFlagCache(c); clock += 30 * 60_000; flagBlockedByControlPlane(ORDINARY, false);
  const m = flagCacheMeta()!;
  for (const k of ["state", "version", "ageSeconds", "maxStaleSeconds", "refreshOk", "refreshFailed", "consecutiveFailures", "breakerOpen", "servedStaleReads", "rejectedRollback", "lastError"]) assert.ok(k in m, `meta has ${k}`);
  assert.equal(m.state, "STALE"); assert.equal(m.version, 2); assert.equal(m.ageSeconds, 1800); assert.ok(m.servedStaleReads >= 1); assert.ok(["FRESH", "STALE", "EXPIRED", "COLD"].includes(m.state), "the /metrics state code lookup still resolves");
});

test("a launch-locked flag the manifest does not lock but the snapshot does follows the snapshot gate bit; the shared consumer never turns a flag on", async () => {
  writeFileSync(join(dir, "cache.json"), file(snap(6, { gate: false })));
  const c = mk(); await c.loadPersisted(); installFlagCache(c);
  assert.equal(flagBlockedByControlPlane(LOCKED, false), true, "snapshot says launch-locked and gate unsatisfied");
  assert.equal(flagBlockedByControlPlane("radiology.unknown_key", false), false, "a key the snapshot does not carry is not blocked (restriction-only)");
  assert.equal(flagBlockedByControlPlane("radiology.unknown_key", true), false, "FRESH: unknown launch-locked key is left to the product's own rows");
});
