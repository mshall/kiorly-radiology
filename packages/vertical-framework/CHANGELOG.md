# Changelog: @kiorly/vertical-framework

Versions are immutable. A version is never re-packed with different content and a tag is never moved; an inconsistent version is superseded by a new one and kept here as audit history.

## 2.1.1 (29 Dec 2026)

Corrects the 2.0.0 provenance discrepancy found by the D-F audit (W39/W48) on current main; additive only. The D-F release was first prepared as 2.0.1, but main advanced 2.0.0 -> 2.1.0 before it landed, so this release takes the next patch above 2.1.0 (2.0.1 was never tagged or published; see the audit trail below).

- The compiler is pinned exactly (`typescript` 7.1.2 in this package's devDependencies, the compiler main uses since W187); `scripts/pack-kvf.ts` fails if the installed compiler differs, so one commit always packs to the same bytes.
- The tarball carries `PROVENANCE.json` (repository, source commit, compiler).
- `scripts/kvf-repro-check.ts` and `test/kvf-release.test.ts` require two packs to be byte-identical and forbid re-using 2.0.0.
- `.github/workflows/kvf-release.yml` (manual, main only): tag `kvf-vX.Y.Z` at the release commit, sha256, CycloneDX SBOM, build-provenance attestation, GitHub release assets.
- `FRAMEWORK_VERSION` (the manifest `frameworkRange` constant) stays `1.11.0`: unchanged on purpose, because changing it can reject existing vertical manifests. Aligning it with the package version is a separate decision.

## 2.1.0 (25 Dec 2026)

- `PeriodGuardPort` hook in `postLedger`/`postMirror` (D-FIN-PERIOD-CLOSE-1 U8, commit `9dd99fc`). No D-F change; recorded for the audit trail.

## 2.0.1 (prepared, never published)

The D-F release was first prepared as 2.0.1 (main still said 2.0.0 and `FeatureFlagDef.owner?`, commit `07ef10d`, had landed without a version bump). Main moved to 2.1.0 before it could merge; the D-F changes ship in 2.1.1 instead. 2.0.1 was never tagged and is not published.

## 2.0.0 (21 Dec 2026), audit note

The published 2.0.0 tarball (sha256 `c19df589b60ee886b54a3d6ce2166b8800b9bf0eb9fb534bab2e32d6eee7c4c7`, vendored by dental and pharmacy) is byte-identical to a pack of commit `113f773` ("libs hard cutover"). It does NOT contain `owner?`; main after `07ef10d` also says 2.0.0, so "2.0.0" names two different contents. Keep consumers on the tarball you pinned; the vendored 2.0.0 file is untouched. Move to 2.1.1 by a normal consumer-initiated pin bump. 2.0.0 is not republished and no tag is placed on it (the source commit is recorded here and in the release policy).
