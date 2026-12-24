import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { signControlPlaneRequest, verifySnapshot } from "@kiorly/contracts";

/**
 * Stage 1 of the marketplace/provider separation (design section 8, row "control plane down"): the last-known-good flag cache.
 *
 * The product pulls the signed control-plane snapshot (ETag, poll), verifies its signature, and keeps the last good copy on disk (atomic write, versioned, with the
 * time it was last confirmed). Evaluation reads memory only and never calls the network. The cache can only RESTRICT what the practice's own flag rows allow:
 * a global (or configured-market) OFF in the snapshot turns a flag off, and a launch-locked flag whose gate the snapshot says is not satisfied is off.
 * It never turns anything on.
 *
 * Fail-closed rules for launch-locked flags:
 *  - COLD: managed (control plane configured) but no snapshot and no cache on disk => launch-locked flags are OFF;
 *  - EXPIRED: the cache is older than KIORLY_FLAGS_MAX_STALE_MS (default 24 h, 0 = unbounded) => launch-locked flags are OFF, ordinary flags keep their last values;
 *  - a cache file whose signature does not verify is ignored (COLD).
 * Monotonic and sticky (V20.2 s11, same rules as the provider-services consumer): a validly signed snapshot whose version is LOWER than the applied one is refused
 * (rejectedRollback, last good copy kept; an equal version is idempotent; a lower one is accepted only through the operator override KIORLY_FLAGS_ACCEPT_VERSION_RESET=<product>),
 * and an OFF is never lifted on this process's clock when its `expiresAt` passes: it stays OFF until a newer verified snapshot lifts it (the origin sweeps expired OFFs and bumps the version).
 * Standalone (no control plane configured) keeps today's behaviour exactly: the cache is not installed and nothing changes.
 *
 * Scope note: the snapshot's per-organisation OFF values are keyed by Kiorly organisation ids and are not applied here (a practice is switched off by its own
 * flag row, which only a Kiorly admin can change); global and market OFF values and the gate bit are applied.
 * Logs and metrics carry versions, ages and counts only: no organisation, patient or request data.
 */
export type CacheState = "UNMANAGED" | "COLD" | "FRESH" | "STALE" | "EXPIRED";

export interface FlagCacheConfig {
  url: string; productKey: string; secret: string; product: string;
  pollMs: number; staleMs: number; maxStaleMs: number | null; cachePath: string; market?: string;
  /** Operator override (KIORLY_FLAGS_ACCEPT_VERSION_RESET=<product>): accept a lower version once, for a deliberate reset of the origin's version counter. */
  acceptVersionReset?: boolean;
}
type Env = Record<string, string | undefined>;

export const SNAPSHOT_PATH = "/api/v1/control/v1/flags/snapshot";
const DEFAULT_POLL_MS = 30_000;
const DEFAULT_STALE_MS = 10 * 60_000;
const DEFAULT_MAX_STALE_MS = 24 * 3_600_000;
const BREAKER_THRESHOLD = 3;
const BREAKER_PROBE_MS = 5 * 60_000;

interface SnapFlag { key: string; launchLocked: boolean; gateSatisfied: boolean; values: { global?: "OFF"; markets?: Record<string, "OFF"> }; expiresAt?: string }
interface Snap { product: string; version: number; generatedAt: string; flags: SnapFlag[]; signature: string }
interface CacheFile { schema: 1; fetchedAt: string; etag: string | null; snapshot: Snap }

const num = (v: string | undefined, d: number, min = 1) => { const n = Number(v); return Number.isFinite(n) && n >= min ? n : d; };

/** null = standalone (no control plane configured). A half-configured control plane throws so the process refuses to start (fail closed). */
export function flagCacheConfig(env: Env, product: string): FlagCacheConfig | null {
  // only KIORLY_CONTROL_PLANE_URL switches the cache on: KIORLY_FLAGS_URL may already be set for other purposes (it is the origin fallback of the reference feed) and must not change behaviour
  const url = (env.KIORLY_CONTROL_PLANE_URL ?? "").trim().replace(/\/+$/, "");
  if (!url) return null;
  const productKey = (env.KIORLY_FLAGS_PRODUCT_KEY ?? "").trim(); const secret = (env.KIORLY_FLAGS_SECRET ?? "").trim();
  if (!productKey || !secret) throw new Error("flag cache: KIORLY_CONTROL_PLANE_URL needs KIORLY_FLAGS_PRODUCT_KEY and KIORLY_FLAGS_SECRET");
  const rawMax = env.KIORLY_FLAGS_MAX_STALE_MS;
  const maxStaleMs = rawMax === undefined || rawMax === "" ? DEFAULT_MAX_STALE_MS : Number(rawMax) === 0 ? null : num(rawMax, DEFAULT_MAX_STALE_MS);
  return {
    url, productKey, secret, product, pollMs: num(env.KIORLY_FLAGS_POLL_MS, DEFAULT_POLL_MS, 1000), staleMs: num(env.KIORLY_FLAGS_STALE_ALERT_MS, DEFAULT_STALE_MS), maxStaleMs,
    cachePath: (env.KIORLY_FLAGS_CACHE_PATH ?? "").trim() || join(tmpdir(), `kiorly-flags-cache-${product}.json`),
    ...(env.KIORLY_FLAGS_MARKET?.trim() ? { market: env.KIORLY_FLAGS_MARKET.trim().toUpperCase() } : {}),
    ...((env.KIORLY_FLAGS_ACCEPT_VERSION_RESET ?? "").trim() === product ? { acceptVersionReset: true } : {}),
  };
}

function shapeError(b: unknown, product: string): string | null {
  const s = b as Partial<Snap> | null;
  if (!s || typeof s !== "object") return "not an object";
  if (s.product !== product) return "unexpected product";
  if (!Number.isInteger(s.version) || (s.version as number) < 0) return "bad version";
  if (typeof s.generatedAt !== "string" || Number.isNaN(Date.parse(s.generatedAt))) return "bad generatedAt";
  if (!Array.isArray(s.flags)) return "flags must be an array";
  for (const f of s.flags) if (!f || typeof f.key !== "string" || typeof f.values !== "object" || f.values === null) return "bad flag entry";
  return null;
}

export class FlagSnapshotCache {
  private snap: Snap | null = null; private byKey = new Map<string, SnapFlag>(); private etag: string | null = null; private fetchedAtMs: number | null = null;
  private lastError: string | null = null; private refreshOk = 0; private refreshFailed = 0; private consecutive = 0; private nextProbeAt = 0; private servedStale = 0; private rejectedRollback = 0; private lastState: CacheState | null = null;
  private timer: ReturnType<typeof setInterval> | null = null; private inflight: Promise<boolean> | null = null;
  readonly cfg: FlagCacheConfig; private readonly deps: { fetch?: typeof fetch; now?: () => number; log?: (line: string) => void };
  constructor(cfg: FlagCacheConfig, deps: { fetch?: typeof fetch; now?: () => number; log?: (line: string) => void } = {}) { this.cfg = cfg; this.deps = deps; }
  private now() { return (this.deps.now ?? Date.now)(); }
  private log(line: string) { (this.deps.log ?? ((l: string) => console.log(JSON.stringify({ name: "flag_cache", msg: l }))))(line); }

  /** Load the last good copy from disk. A missing, unreadable or unverifiable file leaves the cache cold. */
  load(): void {
    try {
      const f = JSON.parse(readFileSync(this.cfg.cachePath, "utf8")) as CacheFile;
      if (f.schema !== 1 || shapeError(f.snapshot, this.cfg.product) || !verifySnapshot(this.cfg.secret, f.snapshot as unknown as Record<string, unknown>)) { this.log("cache file ignored: failed verification"); return; }
      const at = Date.parse(f.fetchedAt); if (Number.isNaN(at)) return;
      this.set(f.snapshot, f.etag, at);
    } catch { /* no cache yet */ }
    this.transition();
  }

  private set(s: Snap, etag: string | null, at: number) { this.snap = s; this.byKey = new Map(s.flags.map((f) => [f.key, f])); this.etag = etag; this.fetchedAtMs = at; }

  state(now = this.now()): CacheState {
    if (!this.snap) return "COLD";
    const age = now - (this.fetchedAtMs ?? 0);
    if (this.cfg.maxStaleMs != null && age > this.cfg.maxStaleMs) return "EXPIRED";
    return age > this.cfg.staleMs ? "STALE" : "FRESH";
  }

  /** True when the control plane (through this cache) switches the flag OFF. `launchLocked` comes from the product's own manifest. Pure memory read. */
  blocks(key: string, launchLocked: boolean, now = this.now()): boolean {
    const st = this.state(now);
    if (st === "STALE" || st === "EXPIRED") this.servedStale++;
    if (launchLocked && (st === "COLD" || st === "EXPIRED")) return true;
    const f = this.byKey.get(key); if (!f) return false;
    // an OFF is never lifted on this clock (V20.2 s11): `expiresAt` is the origin's to enforce, and a lifted OFF arrives as a newer verified snapshot
    if (f.values.global === "OFF") return true;
    if (this.cfg.market && Object.entries(f.values.markets ?? {}).some(([m, v]) => m.toUpperCase() === this.cfg.market && v === "OFF")) return true;
    return (launchLocked || f.launchLocked) && f.gateSatisfied !== true;
  }

  meta(now = this.now()) {
    return { state: this.state(now), version: this.snap?.version ?? null, ageSeconds: this.fetchedAtMs == null ? null : Math.floor((now - this.fetchedAtMs) / 1000), maxStaleSeconds: this.cfg.maxStaleMs == null ? null : Math.floor(this.cfg.maxStaleMs / 1000),
      refreshOk: this.refreshOk, refreshFailed: this.refreshFailed, consecutiveFailures: this.consecutive, breakerOpen: this.consecutive >= BREAKER_THRESHOLD, servedStaleReads: this.servedStale, rejectedRollback: this.rejectedRollback, lastError: this.lastError };
  }

  refresh(): Promise<boolean> { return (this.inflight ??= this.doRefresh().finally(() => { this.inflight = null; })); }

  private async doRefresh(): Promise<boolean> {
    try {
      const { headers } = signControlPlaneRequest({ productKey: this.cfg.productKey, productSecret: this.cfg.secret, method: "GET", path: SNAPSHOT_PATH });
      const res = await (this.deps.fetch ?? fetch)(`${this.cfg.url}${SNAPSHOT_PATH}?product=${encodeURIComponent(this.cfg.product)}`, { headers: { accept: "application/json", ...headers, ...(this.etag ? { "if-none-match": this.etag } : {}) }, signal: AbortSignal.timeout(8000) });
      if (res.status === 304) { this.fetchedAtMs = this.now(); this.persist(); return this.ok(); }
      if (!res.ok) throw new Error(`control plane responded ${res.status}`);
      const body = (await res.json()) as unknown;
      const bad = shapeError(body, this.cfg.product); if (bad) throw new Error(`invalid snapshot: ${bad}`);
      if (!verifySnapshot(this.cfg.secret, body as Record<string, unknown>)) throw new Error("snapshot signature mismatch");
      const incoming = (body as Snap).version;
      if (this.snap && incoming < this.snap.version) {
        if (!this.cfg.acceptVersionReset) { this.rejectedRollback++; throw new Error(`snapshot version ${incoming} is lower than the applied ${this.snap.version}: refused (anti-rollback)`); }
        this.log(`version reset accepted by operator override (from ${this.snap.version} to ${incoming})`);
      }
      this.set(body as Snap, res.headers.get("etag"), this.now()); this.persist(); return this.ok();
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e); this.refreshFailed++; this.consecutive++; this.nextProbeAt = this.now() + BREAKER_PROBE_MS;
      this.log(`refresh failed, keeping last known copy: ${this.lastError}`); this.transition(); return false;
    }
  }
  private ok(): boolean { this.refreshOk++; this.consecutive = 0; this.nextProbeAt = 0; this.lastError = null; this.transition(); return true; }

  private persist(): void {
    if (!this.snap) return;
    try {
      mkdirSync(dirname(this.cfg.cachePath), { recursive: true });
      const tmp = `${this.cfg.cachePath}.${process.pid}.tmp`;
      const file: CacheFile = { schema: 1, fetchedAt: new Date(this.fetchedAtMs ?? this.now()).toISOString(), etag: this.etag, snapshot: this.snap };
      writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 }); renameSync(tmp, this.cfg.cachePath);
    } catch (e) { this.log(`cache write failed: ${e instanceof Error ? e.message : String(e)}`); }
  }

  private transition(): void {
    const st = this.state(); if (st === this.lastState) return;
    const prev = this.lastState; this.lastState = st;
    this.log(`state ${prev ?? "-"} -> ${st} version=${this.snap?.version ?? "-"} failures=${this.consecutive}${st === "FRESH" && prev && prev !== "FRESH" ? " (control plane recovered)" : ""}`);
  }

  /** Poll in the background. While the circuit is open (repeated failures) probe at most every few minutes. */
  start(): void {
    void this.refresh();
    this.timer = setInterval(() => { if (this.consecutive >= BREAKER_THRESHOLD && this.now() < this.nextProbeAt) { this.transition(); return; } void this.refresh().then(() => this.transition()); }, this.cfg.pollMs);
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

let active: FlagSnapshotCache | null = null;
export function installFlagCache(c: FlagSnapshotCache | null): void { active = c; }
export function activeFlagCache(): FlagSnapshotCache | null { return active; }
/** The one hook the flag evaluation calls. No cache installed (standalone) = never blocks. */
export function flagBlockedByControlPlane(key: string, launchLocked: boolean): boolean { return active ? active.blocks(key, launchLocked) : false; }
