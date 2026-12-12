# Agent rules for kiorly-radiology (full text: kiorex-v2/_docs/handbook/02_Architecture_and_Diagrams.md)

1. Layers: `vertical-framework` (KVF) imports nothing but itself and node builtins. Domain packages import only themselves and KVF. Infrastructure (DB, HTTP, cloud SDKs) goes in `apps/*` adapters, never in these packages. `npm run test:arch` enforces it.
2. New vertical: `npm run scaffold -- <id> "<EN>" "<AR>" cap1,cap2`, then follow `_docs/radiology/RAD_PRODUCT_ARCHITECTURE.md`. Never duplicate a shared engine; use a port.
3. Safety: software flags, credentialed humans decide; clinical AI stays DISABLED; never set HARDWARE_VALIDATED or claim validation; payment never gates clinical state; no PHI in events.
4. Synthetic data only. Prefer GitHub Actions for kx-test; no laptop deploy polls, no secrets, no tax-authority code. A rule exception needs an ADR first.
5. GitHub Actions `ci` is the gate — push without a full local Orthanc/browser suite. Fix known-red tests you touched. Optional laptop mirror when debugging CI: `KX_REQUIRE_BROWSER=1 KX_REQUIRE_ORTHANC=1 npm test`.

<!-- kiorex-handoff:begin -->
## Kiorly and Kiorly: read the workspace handoff first
- Start with `_docs/LLM_HANDOFF.md` in the workspace repo `mshall/kiorex-workspace` (canonical handoff), then its `AGENT_ONBOARDING_PROMPT.md`, and the engine, event and flow registries in `platform/traceability/`.
- This repo: Kiorly Radiology and KVF (Dental is `mshall/kiorly-dental`, ADR-107; pack KVF with `npm run pack:kvf`). Push to `main` → green `ci` → **Deploy to kx-test**; if dark-axe CI is red, **workflow_dispatch**. Do not run full local Orthanc/browser as a push tax. Map: workspace `_docs/environments/GITHUB_ACTIONS_KX_TEST_DEPLOY.md`.
- Rules: no laptop AWS deploy polls, no real credentials or PHI, providers stay mock, never touch Dr Ahmed's live data, additive migrations, evidence labels only, fetch and rebase before pushing, never force-push.
<!-- kiorex-handoff:end -->
