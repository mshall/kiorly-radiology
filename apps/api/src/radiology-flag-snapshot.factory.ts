import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { FlagSnapshotConsumer, flagSnapshotConfigFromEnv } from "@kiorly/flag-snapshot";
import type { FlagSnapshotConsumerConfig, FlagSnapshotRuntime, FlagSnapshotStore, StoredFlagSnapshot } from "@kiorly/flag-snapshot";

/**
 * Radiology's settings for the shared signed flag snapshot consumer (`@kiorly/flag-snapshot`, kiorly-backend-components slim pack; W221, AH-C4).
 * Everything that is a rule (signature, anti-rollback, sticky OFF, bounded staleness, cold start, poll breaker, single flight) lives in the shared module.
 * Here live only the three things that are Radiology's own: the settings, the cache file (path and format unchanged), and the product-key names.
 */
type Env = Record<string, string | undefined>;

/**
 * null = standalone (no control plane configured): nothing is installed, flag evaluation is unchanged.
 * A half-configured control plane throws so the process refuses to start (fail closed, D-RAD-1).
 * Only KIORLY_CONTROL_PLANE_URL switches the cache on: KIORLY_FLAGS_URL may already be set for other purposes (it is the origin fallback of the reference feed).
 */
export function flagCacheConfig(env: Env, product: string): FlagSnapshotConsumerConfig | null {
  if (!(env.KIORLY_CONTROL_PLANE_URL ?? "").trim()) return null;
  const base = flagSnapshotConfigFromEnv(env, { product, urlEnv: ["KIORLY_CONTROL_PLANE_URL"], requireCredentials: true, strictShape: false, expiredOffHold: "always", backoff: "breaker" });
  // The shared reader also honours three switches Radiology never had. They are pinned to the old behaviour so no environment variable can widen what the cache does:
  //  - expiredOffHold "always": KIORLY_FLAGS_HOLD_EXPIRED_OFF=0 could lift an expired OFF on this process's clock;
  //  - gateSatisfiedMaxStaleMs null: KIORLY_FLAGS_GATE_SATISFIED_MAX_STALE_MS could keep satisfied launch-locked flags open past the bound;
  //  - localOff empty: KIORLY_FLAGS_LOCAL_OFF (break-glass, narrows only) was not part of this product.
  return { ...base, expiredOffHold: "always", gateSatisfiedMaxStaleMs: null, localOff: new Set() };
}

/** The cache file: `KIORLY_FLAGS_CACHE_PATH`, else the OS temp dir (set it to a persistent volume). Unchanged from the product's own copy. */
export function flagCachePath(env: Env, product: string): string {
  return (env.KIORLY_FLAGS_CACHE_PATH ?? "").trim() || join(tmpdir(), `kiorly-flags-cache-${product}.json`);
}

/**
 * The product's existing cache file format, kept byte-compatible so a rollback of this release (or an older replica) still reads what the new code writes
 * and the new code reads what the old code wrote: `{ schema: 1, fetchedAt, etag, snapshot }`, atomic temp-and-rename, mode 0600.
 * The consumer re-verifies the signature of whatever `load` returns, so the file is never trusted.
 */
export class LegacyRadiologyFlagFileStore implements FlagSnapshotStore {
  readonly filePath: string; private readonly product: string;
  constructor(filePath: string, product: string) { this.filePath = filePath; this.product = product; }

  async load(): Promise<StoredFlagSnapshot | null> {
    let raw: string;
    try { raw = await readFile(this.filePath, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return null; throw new Error("flag cache is unreadable"); }
    let f: { schema?: unknown; fetchedAt?: unknown; etag?: unknown; snapshot?: unknown };
    try { f = JSON.parse(raw); } catch { throw new Error("flag cache is not valid JSON"); }
    if (f?.schema !== 1 || typeof f.fetchedAt !== "string" || (f.etag !== null && typeof f.etag !== "string") || !f.snapshot || typeof f.snapshot !== "object") throw new Error("flag cache has an unexpected shape");
    return { schemaVersion: 1, product: this.product, etag: f.etag as string | null, payload: f.snapshot, fetchedAt: f.fetchedAt, lastAttemptAt: f.fetchedAt, lastError: null };
  }

  async save(r: StoredFlagSnapshot): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify({ schema: 1, fetchedAt: r.fetchedAt, etag: r.etag, snapshot: r.payload }), { mode: 0o600 });
      await rename(tmp, this.filePath);
    } catch { await rm(tmp, { force: true }).catch(() => undefined); throw new Error("flag cache could not be written"); }
  }
}

/** One consumer for this product. The caller loads the cache, installs it and starts polling (see main.ts); nothing here touches the network. */
export function createRadiologyFlagConsumer(cfg: FlagSnapshotConsumerConfig, env: Env, runtime: FlagSnapshotRuntime = {}): FlagSnapshotConsumer {
  const log = runtime.log ?? ((level: "log" | "warn", line: string) => console.log(JSON.stringify({ name: "flag_cache", level, msg: line })));
  return new FlagSnapshotConsumer({ store: new LegacyRadiologyFlagFileStore(flagCachePath(env, cfg.product), cfg.product), config: cfg, runtime: { ...runtime, log } });
}
