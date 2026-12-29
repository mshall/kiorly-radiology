import type { FlagSnapshotConsumer } from "@kiorly/flag-snapshot";

/**
 * Process-wide handle on the control-plane flag cache (D-RAD-2: singleton install stays product glue). The consumer itself is the shared
 * `@kiorly/flag-snapshot` module, configured in `radiology-flag-snapshot.factory.ts` (the design and the fail-closed rules are documented in
 * Docs/service-separation/LKG_FLAG_CACHE_AND_MARKETPLACE_CALLS.md and in kiorly-backend-components docs/FLAG_SNAPSHOT_CONSUMER.md).
 * Standalone (no control plane configured) installs nothing and nothing changes.
 */
let active: FlagSnapshotConsumer | null = null;
export function installFlagCache(c: FlagSnapshotConsumer | null): void { active = c; }
export function activeFlagCache(): FlagSnapshotConsumer | null { return active; }
/** The one hook the flag evaluation calls. No cache installed (standalone) = never blocks. Restriction only: it never turns anything on. */
export function flagBlockedByControlPlane(key: string, launchLocked: boolean): boolean { return active ? active.blocks(key, { launchLocked }) : false; }
/** PHI-free gauges for `/metrics` and `GET /v1/ops/flag-cache`. `state` keeps the name this product always exposed; the shared fields are a superset. */
export function flagCacheMeta() { const m = active?.meta(); return m ? { ...m, state: m.cacheState } : null; }
