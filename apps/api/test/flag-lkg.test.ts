/**
 * DS-2 SP-6 stage 1 (Radiology): last-known-good flag snapshot cache.
 * Pure, offline (stub transaction clients, injected or frozen clock, synthetic flag values). Covers: healthy path identical to the raw
 * config_versions read, bounded staleness (KIORLY_FLAGS_MAX_STALE_MS, 0 disables the bound), cold start and beyond-bound holding protected
 * (launch-locked) flags OFF while ordinary flags keep their last-known values, per-organisation isolation and the bounded cache.
 */
import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { radiologyManifest } from "@kiorly/radiology-domain";
import type { Tx } from "../src/db.ts";
import { effectiveFlags, featureOn, flagOn } from "../src/pacs-integration.ts";
import {
  DEFAULT_FLAGS_MAX_STALE_MS, DEFAULT_FLAGS_STALE_ALERT_MS, FLAG_CONFIG_SQL, FlagLkgCache, PROTECTED_FLAG_KEYS, flagLkgCache,
  flagsMaxStaleMs, flagsStaleAlertMs, isHeldOffWhenUnusable, isProtectedFlag, readFlagConfig, readFlagConfigWithState, resetFlagLkgCacheForTests,
} from "../src/flag-lkg.ts";
import type { FlagConfigValue } from "../src/flag-lkg.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const MIN = 60_000;
const LOCKED = "radiology.marketplace"; // launch-locked (protected): ON only when enabled with gate evidence
const LOCKED_AI = "radiology.ai"; // launch-locked (protected)
const LOCKED_NO_EVIDENCE = "radiology.kiorly_pay"; // launch-locked (protected): enabled without evidence stays OFF
const ORDINARY_ON = "radiology.queue"; // ordinary, defaultOn true, not in the catalogue: ON unless disabled
const ORDINARY_CATALOGUE = "radiology.analytics"; // ordinary, catalogue default ON: turned OFF by its disabled entry
const ORDINARY_NAMED = "radiology.safety.rule_approval"; // ordinary, defaultOn false: ON only when named in enabled
const UNDECLARED = "radiology.custom_future"; // not in the manifest: the healthy path keeps the configured value

const liveValue = (): FlagConfigValue => ({
  enabled: [LOCKED, LOCKED_AI, LOCKED_NO_EVIDENCE, ORDINARY_ON, ORDINARY_NAMED, UNDECLARED],
  disabled: [ORDINARY_CATALOGUE],
  gateEvidence: { [LOCKED]: "GATE-1", [LOCKED_AI]: "GATE-2", [UNDECLARED]: "GATE-X" },
});

type Query = (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
type Stub = { calls: number; sql: string[]; params: unknown[][]; query: Query };
function answering(value: FlagConfigValue | undefined): Stub {
  const src: Stub = {
    calls: 0, sql: [] as string[], params: [] as unknown[][],
    async query(sql: string, params?: unknown[]) {
      src.calls++; src.sql.push(sql); src.params.push(params ?? []);
      if (value === undefined) return { rows: [] }; // the organisation has no 'flags' row yet: a healthy read of {}
      return { rows: [{ value: structuredClone(value) }] };
    },
  };
  return src;
}
function failing(message = "config_versions unavailable"): Stub {
  const src: Stub = { calls: 0, sql: [] as string[], params: [] as unknown[][], async query(): Promise<{ rows: unknown[] }> { src.calls++; throw new Error(message); } };
  return src;
}
const tx = (s: Stub): Tx => s as unknown as Tx;

let saved: { max?: string; stale?: string };
beforeEach(() => {
  saved = { max: process.env.KIORLY_FLAGS_MAX_STALE_MS, stale: process.env.KIORLY_FLAGS_STALE_ALERT_MS };
  delete process.env.KIORLY_FLAGS_MAX_STALE_MS;
  delete process.env.KIORLY_FLAGS_STALE_ALERT_MS;
  resetFlagLkgCacheForTests();
});
afterEach(() => {
  if (saved.max === undefined) delete process.env.KIORLY_FLAGS_MAX_STALE_MS; else process.env.KIORLY_FLAGS_MAX_STALE_MS = saved.max;
  if (saved.stale === undefined) delete process.env.KIORLY_FLAGS_STALE_ALERT_MS; else process.env.KIORLY_FLAGS_STALE_ALERT_MS = saved.stale;
  resetFlagLkgCacheForTests();
});

/** Freeze Date.now for the process-wide cache (it resolves Date.now at call time) so the wired flagOn / effectiveFlags path can be driven over time. */
function freezeNow(start: number): { advance: (ms: number) => void; set: (t: number) => void; restore: () => void } {
  const real = Date.now; let t = start; Date.now = () => t;
  return { advance: (ms) => { t += ms; }, set: (v) => { t = v; }, restore: () => { Date.now = real; } };
}

test("env: KIORLY_FLAGS_MAX_STALE_MS defaults to 24h, 0 disables the bound, invalid keeps the default; protected keys are the launch-locked manifest flags", () => {
  assert.equal(DEFAULT_FLAGS_MAX_STALE_MS, 24 * HOUR);
  assert.equal(flagsMaxStaleMs({}), 24 * HOUR);
  assert.equal(flagsMaxStaleMs({ KIORLY_FLAGS_MAX_STALE_MS: "" }), 24 * HOUR);
  assert.equal(flagsMaxStaleMs({ KIORLY_FLAGS_MAX_STALE_MS: "0" }), null, "0 disables the bound");
  assert.equal(flagsMaxStaleMs({ KIORLY_FLAGS_MAX_STALE_MS: "60000" }), 60_000);
  assert.equal(flagsMaxStaleMs({ KIORLY_FLAGS_MAX_STALE_MS: "-5" }), 24 * HOUR);
  assert.equal(flagsMaxStaleMs({ KIORLY_FLAGS_MAX_STALE_MS: "abc" }), 24 * HOUR);
  assert.equal(flagsStaleAlertMs({}), DEFAULT_FLAGS_STALE_ALERT_MS);
  assert.equal(DEFAULT_FLAGS_STALE_ALERT_MS, 10 * MIN);
  assert.equal(flagsStaleAlertMs({ KIORLY_FLAGS_STALE_ALERT_MS: "0" }), DEFAULT_FLAGS_STALE_ALERT_MS);
  assert.equal(flagsStaleAlertMs({ KIORLY_FLAGS_STALE_ALERT_MS: "1000" }), 1000);
  assert.ok(PROTECTED_FLAG_KEYS.includes(LOCKED) && PROTECTED_FLAG_KEYS.includes(LOCKED_AI) && PROTECTED_FLAG_KEYS.includes(LOCKED_NO_EVIDENCE));
  assert.ok(!PROTECTED_FLAG_KEYS.includes(ORDINARY_ON));
  assert.equal(PROTECTED_FLAG_KEYS.length, radiologyManifest.featureFlags.filter((f) => f.launchLocked).length, "every launch-locked manifest flag and nothing else is protected");
  assert.equal(isProtectedFlag(LOCKED), true);
  assert.equal(isProtectedFlag(ORDINARY_ON), false);
  assert.equal(isHeldOffWhenUnusable(UNDECLARED), true, "a key the manifest does not declare is held off when the snapshot is unusable");
  assert.equal(isHeldOffWhenUnusable(ORDINARY_ON), false);
});

test("healthy path: the exact live read the callers ran before is returned unchanged and recorded; a live change always wins over the cache", async () => {
  const cache = new FlagLkgCache();
  const src = answering(liveValue());
  const value = await readFlagConfig(src, "org-1", cache);
  assert.deepEqual(src.sql, [FLAG_CONFIG_SQL]);
  assert.deepEqual(src.params, [["org-1"]]);
  assert.equal(FLAG_CONFIG_SQL, "select value from config_versions where org_id=$1 and key='flags' order by version desc limit 1", "the wired callers run the same SQL as before");
  assert.deepEqual(value, liveValue(), "the live value is returned exactly as read");
  assert.equal(cache.state("org-1"), "FRESH");

  const live = tx(src);
  const eff = await effectiveFlags(live, "org-1");
  assert.equal(eff[LOCKED], true, "launch-locked flag enabled with gate evidence stays ON on the healthy path");
  assert.equal(eff[LOCKED_AI], true);
  assert.equal(eff[LOCKED_NO_EVIDENCE], false, "launch-locked flag without gate evidence stays OFF on the healthy path");
  assert.equal(eff[ORDINARY_ON], true, "ordinary default-ON flag stays ON");
  assert.equal(eff[ORDINARY_NAMED], true, "ordinary flag enabled by name stays ON");
  assert.equal(eff[ORDINARY_CATALOGUE], false, "ordinary catalogue flag switched OFF by disabled stays OFF");
  assert.equal(eff["radiology.enabled"], true, "the ordinary master flag follows its manifest default (defaultOn)");
  assert.equal(eff["radiology.online_booking"], true, "another ordinary catalogue flag follows its catalogue default");
  assert.equal(eff["radiology.upload_scan"], false, "a launch-locked flag not enabled stays OFF");
  assert.equal(await flagOn(live, "org-1", UNDECLARED), true, "an undeclared key keeps the configured value on the healthy path");
  assert.equal(await featureOn(live, "org-1", UNDECLARED), false, "featureOn still refuses a key the manifest does not declare");
  assert.equal(cache.state("org-1"), "FRESH");
  assert.ok(src.calls > 10, "every evaluation really read the live source");

  // a live change is reflected immediately: a healthy read is never served from the cache
  const changed: FlagConfigValue = { enabled: [LOCKED_AI, ORDINARY_NAMED], disabled: [ORDINARY_CATALOGUE, ORDINARY_ON], gateEvidence: { [LOCKED_AI]: "GATE-2" } };
  const changedStub = answering(changed);
  const rows2 = await readFlagConfig(changedStub, "org-1", cache);
  assert.deepEqual(rows2, changed, "the changed live value is returned as read");
  const eff2 = await effectiveFlags(tx(changedStub), "org-1");
  assert.equal(eff2[LOCKED], false, "a launch-locked flag switched off live is OFF immediately");
  assert.equal(eff2[LOCKED_NO_EVIDENCE], false);
  assert.equal(eff2[LOCKED_AI], true);
  assert.equal(eff2[ORDINARY_ON], false, "an ordinary flag disabled live is OFF immediately");
  assert.equal(eff2[ORDINARY_NAMED], true);
  assert.equal(eff2[ORDINARY_CATALOGUE], false);
  const fb = cache.fallback("org-1");
  assert.equal(fb.state, "FRESH");
  assert.ok(fb.value.enabled?.includes(LOCKED_AI) && !fb.value.enabled?.includes(LOCKED), "the snapshot was refreshed to the new live value");

  // a healthy read of an organisation with no 'flags' row is {} (not a failure): ordinary flags follow their defaults
  const empty = answering(undefined);
  assert.deepEqual(await readFlagConfig(empty, "org-empty", cache), {});
  assert.equal(cache.state("org-empty"), "FRESH");
  const effEmpty = await effectiveFlags(tx(empty), "org-empty");
  for (const k of PROTECTED_FLAG_KEYS) assert.equal(effEmpty[k], false, `protected ${k} is OFF with no configured value`);
  assert.equal(effEmpty["radiology.enabled"], true);
  assert.equal(effEmpty[ORDINARY_ON], true);
  assert.equal(effEmpty[ORDINARY_CATALOGUE], true);
  assert.equal(effEmpty[ORDINARY_NAMED], false);
});

test("source unavailable: cached values serve while FRESH/STALE; beyond the 24h bound protected flags are held OFF and ordinary flags keep their last-known values; recovery refreshes", async () => {
  const clock = freezeNow(NOW);
  try {
    await readFlagConfig(answering(liveValue()), "org-1");
    assert.equal(flagLkgCache.state("org-1"), "FRESH");
    const down = failing();
    const downTx = tx(down);

    clock.advance(MIN);
    let r = await readFlagConfigWithState(down, "org-1");
    assert.equal(r.source, "last-known-good");
    assert.equal(r.state, "FRESH");
    assert.equal(r.protectedHeldOff, false);
    let eff = await effectiveFlags(downTx, "org-1");
    assert.equal(eff[LOCKED], true, "within the bound a launch-locked flag keeps its last-known value (with its gate evidence)");
    assert.equal(eff[LOCKED_AI], true);
    assert.equal(eff[ORDINARY_ON], true);
    assert.equal(eff[ORDINARY_NAMED], true);
    assert.equal(eff[ORDINARY_CATALOGUE], false);
    assert.equal(await flagOn(downTx, "org-1", UNDECLARED), true, "within the bound the cached value is served unchanged");
    assert.equal(await featureOn(downTx, "org-1", LOCKED), true);

    clock.advance(15 * MIN); // 16 minutes after the snapshot: older than the 10-minute alert, within the bound
    r = await readFlagConfigWithState(down, "org-1");
    assert.equal(r.state, "STALE");
    assert.equal(r.protectedHeldOff, false);
    eff = await effectiveFlags(downTx, "org-1");
    assert.equal(eff[LOCKED], true, "STALE keeps the last-known snapshot (protected flags as they were)");
    assert.equal(eff[LOCKED_AI], true);
    assert.equal(eff[ORDINARY_ON], true);
    assert.equal(eff[ORDINARY_CATALOGUE], false, "a row that was OFF stays OFF");
    assert.equal(await flagOn(downTx, "org-1", UNDECLARED), true);
    assert.ok(down.calls >= 3, "every fallback really tried the live source first");

    clock.set(NOW + 24 * HOUR); // exactly at the bound: not yet expired (strictly older expires)
    r = await readFlagConfigWithState(down, "org-1");
    assert.equal(r.state, "STALE");
    assert.equal(r.protectedHeldOff, false);

    clock.set(NOW + 24 * HOUR + 1);
    r = await readFlagConfigWithState(down, "org-1");
    assert.equal(r.state, "EXPIRED");
    assert.equal(r.protectedHeldOff, true);
    eff = await effectiveFlags(downTx, "org-1");
    for (const k of PROTECTED_FLAG_KEYS) assert.equal(eff[k], false, `protected ${k} must be OFF beyond the staleness bound`);
    assert.equal(eff[LOCKED], false, "launch-locked flag held OFF beyond staleness even though the cache had it ON with evidence");
    assert.equal(eff[LOCKED_AI], false, "every launch-locked flag is held OFF beyond staleness");
    assert.equal(eff[ORDINARY_ON], true, "ordinary flags keep their last-known value");
    assert.equal(eff[ORDINARY_NAMED], true, "an ordinary flag enabled by name keeps its last-known value");
    assert.equal(eff[ORDINARY_CATALOGUE], false, "an ordinary flag that was off stays OFF");
    assert.equal(eff["radiology.enabled"], true, "ordinary defaults stay ON");
    assert.equal(await flagOn(downTx, "org-1", UNDECLARED), false, "an undeclared key is not resurrected from an expired snapshot");
    assert.equal(await flagOn(downTx, "org-1", LOCKED), false);
    assert.equal(await flagOn(downTx, "org-1", ORDINARY_ON), true);

    clock.advance(5 * MIN);
    const recovered = await readFlagConfigWithState(answering(liveValue()), "org-1");
    assert.equal(recovered.source, "live");
    assert.equal(recovered.state, "FRESH");
    assert.equal(recovered.protectedHeldOff, false);
    assert.equal(flagLkgCache.state("org-1"), "FRESH", "a successful read refreshes the snapshot");
    assert.equal(await flagOn(tx(answering(liveValue())), "org-1", LOCKED), true, "recovery restores the protected flag");
  } finally {
    clock.restore();
  }
});

test("KIORLY_FLAGS_MAX_STALE_MS=0 disables the staleness bound; a custom bound expires protected flags at the configured age", async () => {
  const clock = freezeNow(NOW);
  try {
    process.env.KIORLY_FLAGS_MAX_STALE_MS = "0";
    await readFlagConfig(answering(liveValue()), "org-1");
    clock.advance(72 * HOUR);
    const unbounded = await readFlagConfigWithState(failing(), "org-1");
    assert.equal(unbounded.state, "STALE");
    assert.equal(unbounded.protectedHeldOff, false);
    let eff = await effectiveFlags(tx(failing()), "org-1");
    assert.equal(eff[LOCKED], true, "0 disables the bound: protected flags keep their last-known value");

    process.env.KIORLY_FLAGS_MAX_STALE_MS = String(2 * HOUR);
    clock.advance(1);
    const expired = await readFlagConfigWithState(failing(), "org-1");
    assert.equal(expired.state, "EXPIRED", "age 72h > custom bound 2h: the cached snapshot was recorded 72h ago");
    assert.equal(expired.protectedHeldOff, true);
    eff = await effectiveFlags(tx(failing()), "org-1");
    assert.equal(eff[LOCKED], false, "the custom bound holds protected flags OFF once exceeded");
    assert.equal(eff[LOCKED_AI], false);
    assert.equal(eff[ORDINARY_ON], true, "ordinary flags keep their last-known value under the custom bound");
    assert.equal(eff[ORDINARY_NAMED], true);
  } finally {
    clock.restore();
  }
});

test("cold start (no cached snapshot, source unavailable): protected flags are held OFF, ordinary flags follow their defaults, nothing throws", async () => {
  const down = failing();
  const r = await readFlagConfigWithState(down, "org-cold");
  assert.equal(r.source, "last-known-good");
  assert.equal(r.state, "COLD");
  assert.equal(r.protectedHeldOff, true);
  assert.deepEqual(r.value, {});
  assert.equal(flagLkgCache.state("org-cold"), "COLD");
  const eff = await effectiveFlags(tx(down), "org-cold");
  for (const k of PROTECTED_FLAG_KEYS) assert.equal(eff[k], false, `protected ${k} must be OFF on a cold start`);
  assert.equal(eff[LOCKED], false);
  assert.equal(eff[LOCKED_AI], false);
  assert.equal(eff[LOCKED_NO_EVIDENCE], false);
  assert.equal(eff[ORDINARY_ON], true, "ordinary manifest defaultOn flags follow the documented no-row default");
  assert.equal(eff[ORDINARY_CATALOGUE], true, "ordinary catalogue flags follow their documented no-row default");
  assert.equal(eff[ORDINARY_NAMED], false, "ordinary default-OFF flags stay OFF on a cold start");
  assert.equal(eff["radiology.enabled"], true, "the ordinary master flag follows its manifest default (defaultOn)");
  assert.equal(await flagOn(tx(down), "org-cold", UNDECLARED), false, "nothing is resurrected on a cold start");
  assert.equal(await featureOn(tx(down), "org-cold", LOCKED), false);
});

test("the cache is per organisation and bounded: another centre's values never leak, the oldest organisation is evicted", async () => {
  const cache = new FlagLkgCache({ now: () => NOW, maxOrgs: 2 });
  await readFlagConfig(answering(liveValue()), "org-a", cache);
  await readFlagConfig(answering({}), "org-b", cache);
  const a = await readFlagConfigWithState(failing(), "org-a", cache);
  assert.ok(a.value.enabled?.includes(LOCKED) && a.value.gateEvidence?.[LOCKED] === "GATE-1", "org-a keeps its own snapshot");
  const b = await readFlagConfigWithState(failing(), "org-b", cache);
  assert.ok(!(b.value.enabled ?? []).includes(LOCKED), "org-b's empty snapshot does not inherit org-a's flags");
  assert.equal(b.value.gateEvidence?.[LOCKED], undefined);
  assert.equal(cache.state("org-b"), "FRESH", "an empty live read is a successful snapshot, not COLD");
  await readFlagConfig(answering(liveValue()), "org-c", cache);
  assert.equal(cache.size(), 2);
  assert.equal(cache.state("org-a"), "COLD", "the oldest entry was evicted, so org-a fails closed until its next live read");
  const evicted = await readFlagConfigWithState(failing(), "org-a", cache);
  assert.equal(evicted.state, "COLD");
  assert.equal(evicted.protectedHeldOff, true);
  assert.deepEqual(evicted.value, {});
});

test("the snapshot is a copy: mutating the live value after a read does not change the cached fallback", async () => {
  const cache = new FlagLkgCache({ now: () => NOW });
  const live = liveValue();
  await readFlagConfig(answering(live), "org-copy", cache);
  cache.record("org-copy", live);
  live.enabled?.push("radiology.injected");
  live.enabled?.splice(0, live.enabled.length);
  live.disabled?.splice(0, live.disabled.length);
  if (live.gateEvidence) delete live.gateEvidence[LOCKED];
  const fb = cache.fallback("org-copy");
  assert.ok(fb.value.enabled?.includes(LOCKED), "the recorded enabled list is a copy");
  assert.equal(fb.value.gateEvidence?.[LOCKED], "GATE-1", "the recorded gate evidence is a copy");
});

test("the process-wide cache is reset by its test seam", async () => {
  assert.equal(flagLkgCache.size(), 0);
  await readFlagConfig(answering(liveValue()), "org-global");
  assert.equal(flagLkgCache.state("org-global"), "FRESH");
  resetFlagLkgCacheForTests();
  assert.equal(flagLkgCache.size(), 0);
  assert.equal(flagLkgCache.state("org-global"), "COLD");
});
