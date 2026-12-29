# Kiorly Radiology: last-known-good flag cache and marketplace runtime calls

Stage 1 of the marketplace / provider-services separation (design: marketplace `Docs/SERVICE_SEPARATION_DESIGN.md`, section 8). Evidence labels: BUILT, FIXTURE_TESTED. Nothing here is DEPLOYED_TEST or VERIFIED_TEST.

## Before
Radiology evaluated flags only from the organisation's versioned `flags` configuration plus the manifest (engines `flagGate`, `src/pacs-integration.ts`). It never read the marketplace control-plane snapshot, so there was nothing to cache and no fail-closed behaviour for a control-plane outage.

## Now (opt in; standalone default is unchanged)
The consumer is the shared `@kiorly/flag-snapshot` module (see "Shared consumer" below); Radiology's own settings are in `src/radiology-flag-snapshot.factory.ts`, the process-wide handle in `src/flag-snapshot-cache.ts`. Switched on only by `KIORLY_CONTROL_PLANE_URL` (`KIORLY_FLAGS_URL` alone does not: `reference-sync.ts` uses it as the reference-feed origin). A half-configured control plane (URL without `KIORLY_FLAGS_PRODUCT_KEY` and `KIORLY_FLAGS_SECRET`) refuses to start.
- Pulls the signed snapshot for product `kiorly-radiology` (ETag, `KIORLY_FLAGS_POLL_MS`, default 30 s), verifies the signature, writes the last good copy atomically to `KIORLY_FLAGS_CACHE_PATH` (default in the OS temp dir: set it to a persistent volume), versioned, with the time it was last confirmed.
- Evaluation (`flagOn`, `featureOn`) reads memory only. The cache can only restrict: a global (or `KIORLY_FLAGS_MARKET`) OFF, or a launch-locked flag whose gate the snapshot says is not satisfied, turns a flag off. It never turns a flag on. Per-organisation OFF values in the snapshot are not applied (keyed by Kiorly organisation ids); a centre is switched off by its own configuration.
- Fail closed: COLD (managed, no snapshot, no cache) and EXPIRED (older than `KIORLY_FLAGS_MAX_STALE_MS`, default 24 h, `0` = unbounded) hold launch-locked flags OFF; ordinary flags keep their last values. A cache file that fails verification is ignored.
- Monotonic and sticky (V20.2 s11): a validly signed snapshot with a LOWER version than the applied one is refused (`rejectedRollback` in `GET /v1/ops/flag-cache`, last good copy kept; equal version is idempotent); a deliberate reset of the origin's version counter needs the operator override `KIORLY_FLAGS_ACCEPT_VERSION_RESET=kiorly-radiology`. An OFF is never lifted on this process's clock when its `expiresAt` passes: it stays OFF until a newer verified snapshot lifts it.
- Poll breaker: after 3 consecutive failures, probe every 5 minutes. State changes are logged once, versions and counts only.
- Metrics (`/metrics`): `rm_flag_cache_age_seconds`, `rm_flag_cache_state_code` (0 fresh, 1 stale, 2 expired, 3 cold), `rm_flag_cache_refresh_failed_total`, `rm_flag_cache_consecutive_failures`, `rm_flag_cache_stale_reads_total`. Admin read: `GET /v1/ops/flag-cache` (KIORLY_ADMIN).
- Tests: `apps/api/test/flag-cache.test.ts` (including the control-plane-down drill), `flag-cache-monotonic.test.ts`, `flag-cache-shared.test.ts` (settings pins, unchanged cache file format, D-PHA style fail-closed rules).

Rollout caution: where the control-plane catalogue marks a Radiology key launch-locked and the manifest does not, the key follows the snapshot gate bit once the cache is on. Confirm gate evidence for the `radiology.*` keys in the control plane before setting `KIORLY_CONTROL_PLANE_URL` on an environment.

## Shared consumer (W221, AH-C4)
The signed poll, last-known-good, anti-rollback, sticky OFF, bounded staleness and poll breaker are ONE implementation shared by the Kiorly products: kiorly-backend-components `src/flag-snapshot` (docs `docs/FLAG_SNAPSHOT_CONSUMER.md`), consumed here as the slim pack `@kiorly/flag-snapshot` 0.3.0, vendored like the other libraries (`vendor/kiorly-flag-snapshot-0.3.0.tgz`, `file:` dependency in `apps/api/package.json`, checked-in tarball).
- Source commit: kiorly-backend-components `2e19bcb39257ba588f9267483860e62819989b47` (never `06ea519c`). Rebuild (only to move the pin): check that commit out in a scratch directory, then from a directory where `typescript` resolves with a `bin/tsc` export (TypeScript 6.x, for example `tools/ts-api`) run `node <checkout>/tools/pack-slim.mjs --contracts <repo>/node_modules/@kiorly/contracts --out <scratch dir>` and copy the tarball into `vendor/`. Use a scratch `--out`: the script deletes everything in its output directory. `--contracts` must be an installed copy that can resolve `ajv`, not an unpacked tarball.
- Settings pinned here (the shared reader also honours switches this product never had): sticky OFF `always`, no extension for satisfied launch-locked flags, no break-glass list. No environment variable can change them.
- Cache file: same path (`KIORLY_FLAGS_CACHE_PATH`) and same format (`{ schema, fetchedAt, etag, snapshot }`), through `LegacyRadiologyFlagFileStore`, so an old file loads and a rollback of this release reads what the new code writes.
- Behaviour that differs from the old copy, stricter, cosmetic or additive (none changes a flag default): the poll sends `If-None-Match` in that spelling; `GET /v1/ops/flag-cache` and `/metrics` keep their names and gain the shared fields (superset); log lines carry a `level` field; the request timeout can now be set with `KIORLY_FLAGS_TIMEOUT_MS` (default stays 8 s).

## Runtime calls from Radiology to the marketplace API
| Call | Where | Timeout | Class | Protection |
|---|---|---|---|---|
| Flag snapshot GET (opt in) | `@kiorly/flag-snapshot` via `radiology-flag-snapshot.factory.ts` | 8 s | ESSENTIAL (config), served from cache | LKG cache, bounded staleness, poll breaker |
| Connection intake POST `/api/v1/partners/v1/connection-requests` | `kiorly-connect.ts` | 8 s | ESSENTIAL for onboarding (user initiated) | explicit error |
| Passport scan redeem (real client, `KIORLY_BASE_URL`) | `kiorly-passport.client.ts` | 8 s | ESSENTIAL for that patient flow | fail closed, 503 |
| Outbox webhook POST (`RM_KIORLY_WEBHOOK_URL`) | `main.ts` `signedWebhookSender` | 10 s (framework default) | ESSENTIAL, asynchronous | durable outbox, retry, dead letter |
| Reviews list and reply (framework reviews client) | `reviews.ts` | 10 s | NON-ESSENTIAL | breaker `PARTNER_API` (`guardedFetch`) |
| Reference feed (imaging catalogue), periodic | `reference-sync.ts` | 30 s per page | NON-ESSENTIAL, failure keeps the previous version | none needed (periodic) |

Other services (not the marketplace): Passport identity authorize and workspace check, Kiorly Pay, Messaging Hub, notifier webhook (5 s).
Inbound from the marketplace: partner API reads, inbound inbox events, vertical routes.

Breaker (`src/marketplace-circuit.ts`): opens after 5 consecutive failures (network error, timeout, HTTP 5xx; 4xx counts as success), fails fast for 30 s, then one probe; `KIORLY_MARKETPLACE_BREAKER_THRESHOLD` and `KIORLY_MARKETPLACE_BREAKER_COOLDOWN_MS`. Tests: `test/marketplace-circuit.test.ts`.

## Open items (UNVERIFIED)
- Not run against the live control plane or kx-test; the drill is offline. Whether a `kiorly-radiology` product registration and key exist in the TEST control plane is not verified.
- The cache directory must be on a persistent volume in the container; not verified on ECS.
- Per-organisation and market scoping of control-plane OFF values is not applied.
