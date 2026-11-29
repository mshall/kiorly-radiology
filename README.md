# kiorly-radiology

Kiorly Radiology Management (Kiorly RM) and the Kiorly Vertical Framework (KVF). Documents: `kiorex-v2/_docs/radiology/`, ADR-069..075 in `_docs/adr/`. Agent rules: `AGENTS.md`.

| Package | Purpose | Tests |
|---|---|---|
| `packages/vertical-framework` | Manifest, registry, capability catalogue, operating-mode and marketplace resolvers, scaffold generator, conformance suite, reference SCAFFOLD vertical | 14 |
| `packages/radiology-domain` | Domain core: five state machines, referral verification, screening, slot rules, report signing and versions, critical findings, events, PACS port and simulator, shared-engine ports, vertical manifest | 29 |
| `packages/edge-gateway` | Edge Gateway core: encrypted store-and-forward queue, duplicate suppression, retry, reconciliation, no device control, compatibility matrix | 7 |
| `packages/interop-fhir` | FHIR R4 mapping (shape-checked only) | 6 |
| `apps/api` | Postgres API: tenancy with row level security, equipment slot exclusion constraint, outbox, hash-chained audit, full referral-to-report flow, payments mirror, critical-finding worker, HTTP router | 40 e2e |
| `test/architecture.test.ts` | Three-layer fitness functions | 7 |

```bash
npm install
npm test          # needs local Postgres on 5433 (postgres/postgres); throwaway databases are created and dropped
npm run typecheck
RM_MODE=simulated DATABASE_URL=... RM_TOKEN_SECRET=... RM_ATTESTATION_SECRET=... RM_IMAGE_SECRET=... npm start -w @kiorly/radiology-api   # local development only
```

Safety statements: clinical AI is disabled; every integration is NOT_VALIDATED; PACS, Pay and notification adapters are simulators and the server refuses to start in any other mode; no UI, no deploy, no real device or clinical validation. Synthetic data only.
