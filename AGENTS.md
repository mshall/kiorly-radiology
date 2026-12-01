# Agent rules for kiorly-radiology (full text: kiorex-v2/_docs/handbook/02_Architecture_and_Diagrams.md)

1. Layers: `vertical-framework` (KVF) imports nothing but itself and node builtins. Domain packages import only themselves and KVF. Infrastructure (DB, HTTP, cloud SDKs) goes in `apps/*` adapters, never in these packages. `npm run test:arch` enforces it.
2. New vertical: `npm run scaffold -- <id> "<EN>" "<AR>" cap1,cap2`, then follow `_docs/radiology/RAD_PRODUCT_ARCHITECTURE.md`. Never duplicate a shared engine; use a port.
3. Safety: software flags, credentialed humans decide; clinical AI stays DISABLED; never set HARDWARE_VALIDATED or claim validation; payment never gates clinical state; no PHI in events.
4. Synthetic data only. No deploy, no secrets, no tax-authority code. A rule exception needs an ADR first.
5. Run `npm test` (must stay green) before committing.
