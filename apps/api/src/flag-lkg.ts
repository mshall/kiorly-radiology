/**
 * DS-2 SP-6 stage 1 for Kiorly Radiology: last-known-good (LKG) flag snapshot cache.
 *
 * Radiology's flag authority is the organisation's versioned `flags` configuration value (`config_versions` key 'flags': enabled / disabled /
 * gateEvidence), evaluated by `flagOn` / `featureOn` / `effectiveFlags` in pacs-integration.ts (unchanged). This module keeps the value of the last
 * successful read, per organisation, in process memory:
 *  - the healthy path is untouched: a successful read records the value and returns exactly what the read returned (the live answer always wins);
 *  - only when the flag source cannot be read is the last-known-good value evaluated instead, so ordinary capabilities keep their last values;
 *  - launch-locked (protected) flags are held OFF on a cold start (nothing cached yet) and once the cached snapshot is older than the staleness
 *    bound (KIORLY_FLAGS_MAX_STALE_MS, default 24 h; 0 disables the bound) — never fail open. On a cold start ordinary flags follow their manifest /
 *    catalogue defaults; beyond the bound ordinary flags keep their last-known values and undeclared keys are dropped;
 *  - FRESH / STALE are alerting states only: cached values are still served with protected flags as they were; EXPIRED holds them OFF.
 *
 * In-memory on purpose: no schema or migration change, and after a restart the cache is COLD until the first successful read (launch-locked flags
 * therefore fail closed during a source outage that spans a restart). Nothing here logs flag values: only state and counts are kept.
 */
import { radiologyManifest } from "@kiorly/radiology-domain";

export type FlagCacheState = "COLD" | "FRESH" | "STALE" | "EXPIRED";
/** The `flags` configuration value stored in `config_versions` (same shape `flagOn` / `featureOn` read before the cache existed). */
export type FlagConfigValue = { enabled?: string[]; disabled?: string[]; gateEvidence?: Record<string, string> };
/** Plain, copied form of the value kept in the snapshot (a later mutation of the live object cannot change it). */
export type FlagConfigSnapshot = { enabled: string[]; disabled: string[]; gateEvidence: Record<string, string> };

export const FLAGS_MAX_STALE_ENV = "KIORLY_FLAGS_MAX_STALE_MS";
export const FLAGS_STALE_ALERT_ENV = "KIORLY_FLAGS_STALE_ALERT_MS";
/** Bounded staleness: beyond this age launch-locked flags are held OFF. Override with KIORLY_FLAGS_MAX_STALE_MS; 0 disables the bound. */
export const DEFAULT_FLAGS_MAX_STALE_MS = 24 * 60 * 60 * 1000;
/** Age at which the cache is reported STALE (alerting only). */
export const DEFAULT_FLAGS_STALE_ALERT_MS = 10 * 60 * 1000;
const DEFAULT_MAX_ORGS = 1000;

type Env = Record<string, string | undefined>;
const envValue = (env: Env, name: string): string | undefined => { const v = env[name]?.trim(); return v ? v : undefined; };

/** Maximum snapshot age before protected flags are held OFF; null = unbounded (KIORLY_FLAGS_MAX_STALE_MS=0). Invalid values keep the default. */
export function flagsMaxStaleMs(env: Env = process.env): number | null {
  const raw = envValue(env, FLAGS_MAX_STALE_ENV);
  if (raw === undefined) return DEFAULT_FLAGS_MAX_STALE_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_FLAGS_MAX_STALE_MS;
  return n === 0 ? null : n;
}

/** Age at which the cache is reported STALE; invalid or non-positive values keep the default. */
export function flagsStaleAlertMs(env: Env = process.env): number {
  const raw = envValue(env, FLAGS_STALE_ALERT_ENV);
  const n = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_FLAGS_STALE_ALERT_MS;
}

const KNOWN_FLAGS: ReadonlySet<string> = new Set(radiologyManifest.featureFlags.map((f) => f.key));
const LAUNCH_LOCKED: ReadonlySet<string> = new Set(radiologyManifest.featureFlags.filter((f) => f.launchLocked).map((f) => f.key));

/** Launch-locked flags are protected: they are held OFF whenever the snapshot is not usable (cold start or beyond the staleness bound). */
export const PROTECTED_FLAG_KEYS: readonly string[] = [...LAUNCH_LOCKED];
export const isProtectedFlag = (key: string): boolean => LAUNCH_LOCKED.has(key);
/** A key is held OFF when the snapshot is not usable if it is launch-locked (protected) or the manifest does not declare it. */
export const isHeldOffWhenUnusable = (key: string): boolean => LAUNCH_LOCKED.has(key) || !KNOWN_FLAGS.has(key);

const stringList = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string"))] : []);
const evidenceMap = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (v && typeof v === "object" && !Array.isArray(v)) for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (typeof x === "string") out[k] = x;
  return out;
};
/** Copy the value the flag path read into a plain snapshot (only the three fields `flagOn` / `featureOn` use). */
export function snapshotFlagConfig(raw: unknown): FlagConfigSnapshot {
  const v = (raw && typeof raw === "object" ? raw : {}) as FlagConfigValue;
  return { enabled: stringList(v.enabled), disabled: stringList(v.disabled), gateEvidence: evidenceMap(v.gateEvidence) };
}

type Entry = { value: FlagConfigSnapshot; fetchedAt: number };

export class FlagLkgCache {
  private readonly entries = new Map<string, Entry>();
  private readonly clock: () => number;
  private readonly maxOrgs: number;
  constructor(opts: { now?: () => number; maxOrgs?: number } = {}) {
    this.clock = opts.now ?? (() => Date.now());
    this.maxOrgs = opts.maxOrgs != null && opts.maxOrgs > 0 ? opts.maxOrgs : DEFAULT_MAX_ORGS;
  }
  now(): number { return this.clock(); }
  /** Record a successful read. The value is copied to plain arrays/maps, so a later mutation of the live object cannot change the snapshot. */
  record(orgId: string, value: unknown): void {
    this.entries.delete(orgId);
    this.entries.set(orgId, { fetchedAt: this.clock(), value: snapshotFlagConfig(value) });
    for (const oldest of this.entries.keys()) { if (this.entries.size <= this.maxOrgs) break; this.entries.delete(oldest); }
  }
  /** Pure read: cache state at `now` (default: the injected clock). COLD = nothing cached; FRESH/STALE/EXPIRED = age of the cached snapshot. */
  state(orgId: string, now: number = this.clock()): FlagCacheState {
    const e = this.entries.get(orgId); if (!e) return "COLD";
    const age = Math.max(0, now - e.fetchedAt);
    const max = flagsMaxStaleMs();
    if (max !== null && age > max) return "EXPIRED";
    return age > flagsStaleAlertMs() ? "STALE" : "FRESH";
  }
  /**
   * Value to evaluate when the live flag source cannot be read at `now`.
   *  - COLD: no snapshot exists → `{}` → manifest/catalogue defaults; every launch-locked/protected flag stays OFF (no gate evidence).
   *  - EXPIRED: the last-known value with launch-locked flags and undeclared keys removed from `enabled` and `gateEvidence` (and undeclared keys
   *    from `disabled`): launch-locked flags become OFF without gate evidence, ordinary manifest flags keep their last-known values.
   *  - FRESH / STALE: the last-known value exactly as recorded (protected flags stay as they were).
   */
  fallback(orgId: string, now: number = this.clock()): { value: FlagConfigValue; state: FlagCacheState; protectedHeldOff: boolean } {
    const state = this.state(orgId, now);
    const e = this.entries.get(orgId);
    if (!e) return { value: {}, state, protectedHeldOff: true };
    if (state === "EXPIRED") {
      const enabled = e.value.enabled.filter((k) => !isHeldOffWhenUnusable(k));
      const disabled = e.value.disabled.filter((k) => KNOWN_FLAGS.has(k));
      const gateEvidence: Record<string, string> = {};
      for (const [k, v] of Object.entries(e.value.gateEvidence)) if (!isHeldOffWhenUnusable(k)) gateEvidence[k] = v;
      return { value: { enabled, disabled, gateEvidence }, state, protectedHeldOff: true };
    }
    return { value: { enabled: [...e.value.enabled], disabled: [...e.value.disabled], gateEvidence: { ...e.value.gateEvidence } }, state, protectedHeldOff: false };
  }
  clear(): void { this.entries.clear(); }
  size(): number { return this.entries.size; }
}

/** Process-wide last-known-good cache used by the flag read path. */
export const flagLkgCache = new FlagLkgCache();

/** Test seam: forget every cached snapshot (the process starts COLD again). */
export function resetFlagLkgCacheForTests(): void { flagLkgCache.clear(); }

/** The organisation's flag configuration value, read from `config_versions`: the exact SQL flagOn / featureOn ran before. */
export const FLAG_CONFIG_SQL = "select value from config_versions where org_id=$1 and key='flags' order by version desc limit 1";

/** Minimal shape of the transaction client read here (a `pg` PoolClient / Tx satisfies it); kept structural so tests need no database. */
export type FlagQueryable = { query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }> };

export type FlagConfigRead = { value: FlagConfigValue; source: "live" | "last-known-good"; state: FlagCacheState; protectedHeldOff: boolean };

/**
 * Read the organisation's flag configuration value through the LKG cache: the live value when `config_versions` answers (and it becomes the
 * last-known-good snapshot), else the cached snapshot under the staleness bound, with launch-locked flags held OFF when COLD or EXPIRED.
 * Never throws from the flag read.
 */
export async function readFlagConfigWithState(c: FlagQueryable, orgId: string, cache: FlagLkgCache = flagLkgCache): Promise<FlagConfigRead> {
  try {
    const res = await c.query(FLAG_CONFIG_SQL, [orgId]);
    const value = (((res.rows ?? [])[0] as { value?: unknown } | undefined)?.value ?? {}) as FlagConfigValue;
    cache.record(orgId, value);
    return { value, source: "live", state: cache.state(orgId), protectedHeldOff: false };
  } catch {
    const fb = cache.fallback(orgId);
    return { value: fb.value, source: "last-known-good", state: fb.state, protectedHeldOff: fb.protectedHeldOff };
  }
}

/**
 * Drop-in replacement for the raw `config_versions` flag read flagOn / featureOn ran before: the live value on success (the old query), else the
 * last-known-good value. Callers keep evaluating with the same flagGate / default rules, so healthy evaluation is unchanged.
 */
export async function readFlagConfig(c: FlagQueryable, orgId: string, cache: FlagLkgCache = flagLkgCache): Promise<FlagConfigValue> {
  return (await readFlagConfigWithState(c, orgId, cache)).value;
}
