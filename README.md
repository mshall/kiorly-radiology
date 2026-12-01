# kiorly-radiology

Kiorly Radiology Management (Kiorly RM), Kiorly Dental Management (Kiorly DM, ADR-095: hosted here for Phase 0) and the Kiorly Vertical Framework (KVF 1.2.0). Documents: `kiorex-v2/_docs/radiology/`, ADR-069..075 in `_docs/adr/`. Agent rules: `AGENTS.md`.

| Package | Purpose | Tests |
|---|---|---|
| `packages/vertical-framework` | Manifest, registry, capability catalogue, operating-mode and marketplace resolvers, scaffold generator, conformance suite, reference SCAFFOLD vertical | 14 |
| `packages/radiology-domain` | Domain core: five state machines, referral verification, screening, slot rules, report signing and versions, critical findings, events, PACS port and simulator, shared-engine ports, vertical manifest | 29 |
| `packages/edge-gateway` | Edge Gateway core: encrypted store-and-forward queue, duplicate suppression, retry, reconciliation, no device control, compatibility matrix | 7 |
| `packages/interop-fhir` | FHIR R4 mapping (shape-checked only) | 6 |
| `apps/api` | Postgres API: tenancy with row level security, equipment slot exclusion constraint, outbox, hash-chained audit, full referral-to-report flow, payments mirror, critical-finding worker, HTTP router | 40 e2e |
| `packages/dental-domain` | Kiorly Dental engine (KDE): FDI/Universal/Palmer numbering, surface odontogram with sealed versioned snapshots and comparison, six-site perio, treatment plans (clinical, payment and insurance as separate machines), specialty records, dental lab work orders, sterilization and recall, chairs and equipment, imaging via Radiology, listing de-duplication, Egypt localization, config, manifest | 31 |
| `apps/dental-api` | Dental Postgres API: RLS tenancy, gates (flags off = writes 403, reads still work), chair exclusion constraint, outbox, hash-chained audit, four-mode, security and resilience e2e | 33 e2e |
| `test/architecture.test.ts`, `test/registry.test.ts` | Three-layer fitness functions; radiology and dental register together | 9 |

```bash
npm install
npm test          # needs local Postgres on 5433 (postgres/postgres); throwaway databases are created and dropped
npm run typecheck
RM_MODE=simulated DATABASE_URL=... RM_TOKEN_SECRET=... RM_ATTESTATION_SECRET=... RM_IMAGE_SECRET=... npm start -w @kiorly/radiology-api   # local development only
```

Safety statements: clinical AI is disabled; every integration is NOT_VALIDATED; the deployment-default PACS, Pay and notification adapters are simulators and the server refuses to start in any other mode (a tenant can additionally enable its own DICOMweb PACS and Google Drive export behind launch-locked flags: see `_docs/radiology/RAD_PACS_DRIVE_INTEGRATION.md`); no deploy, no real device or clinical validation. Synthetic data only.


## PACS (DICOMweb) and Google Drive (1 Dec 2026)
Per-tenant DICOMweb archive (QIDO/WADO/STOW, TLS and mTLS, credentials by secret reference), viewer launch with a read-only proxy, report attach-back as DICOM SR, worklist builder and MPPS mapping; Google Drive export with consent, `drive.file`, resumable upload and disconnect. Local test PACS: `scripts/orthanc-test-env.sh up` (Orthanc in Docker, synthetic data). Drive test mode: `RM_DRIVE_MODE=mock`. Everything is off until the flags `radiology.pacs.dicomweb` and `radiology.drive_sync` are enabled for an organisation. Docs: `_docs/radiology/RAD_PACS_DRIVE_INTEGRATION.md`, ADR-098.


---

## Status and documentation (1 Dec 2026)

Radiology (RM), Dental (DM) and the Vertical Framework.

| Area | Status |
|---|---|
| Radiology RIS: referral, booking and drag-to-reschedule calendar, modality worklist and MPPS, acquisition, QC, reporting (templates, peer review, sign, release, addendum, critical results), sealed report with public verification, consented sharing, patient-app endpoints, billing hooks and invoices, KPIs, notifications, onboarding, demo seed, ops metrics and alerts; web console EN/AR RTL light/dark; Edge Gateway core | **BUILT** (tests in `RAD_COMPLETION_REPORT.md`); clinical AI disabled; PACS, Drive, notification provider, payments, modalities, e-signature **UNVERIFIED** (see `RAD_EXTERNAL_ITEMS.md`) |
| PACS over DICOMweb (QIDO, WADO, STOW, TLS, mTLS, viewer proxy, DICOM SR attach-back, MWL/MPPS builders) | **FIXTURE_TESTED** against a local Orthanc 1.13.1 with synthetic data; **OFF** (`radiology.pacs.dicomweb`) |
| Google Drive export | **FIXTURE_TESTED** against a mock server only; **OFF** (`radiology.drive_sync`, `RM_DRIVE_MODE=off|mock|real`) |
| Real Google OAuth, vendor PACS, real modality, KMS-backed secret store | **UNVERIFIED**; `RM_SECRETS_KEY` and `RM_IDENTITY_KEY` needed before enablement |
| Referral intake from the Clinic | contracts 1.19.0 events **BUILT** on the Clinic side |
| Dental (KDE): engine, API, web workspace (odontogram, perio, plans, consents, chairs, billing, sterilization, lab), staff app module, patient plan and visits | **BUILT** as a production product, manifest **BETA**, `dental.*` flags **OFF** (ADR-095); consent wording, GDN1 and GDN2, Passport client, messaging provider **UNVERIFIED** (`_docs/dental/DENTAL_COMPLETION_REPORT.md`) |
| Patient results path (Radiology side `/v1/me/reports*`) | **BUILT**; the Kiorex proxy and patient app screens are **BUILT** with a **MOCK** port (`_docs/radiology/RAD_PRODUCT_ARCHITECTURE.md` section 8) |
| Diagram sets (architecture, sequence, state machine, ER, deployment, swimlane) | Radiology and Dental, rendered with the Mermaid CLI 1 Dec 2026 (`_docs/architecture/SYSTEM_DIAGRAMS.md` section 8) |

Run and test: see the sections above.

Labels: **BUILT** (code and tests pushed), **FIXTURE_TESTED** (local mocks or fixtures only), **SIMULATED** (built-in simulator), **OFF** (flag or mode keeps it disabled), **UNVERIFIED** (needs a human, vendor, regulator or counsel). Nothing is deployed from this programme. Diagram atlas (system, eRx, Lab, Radiology, provider config, identity, environments): `kiorex-v2/_docs/architecture/SYSTEM_DIAGRAMS.md`. Handoff and remaining work: `kiorex-v2/_docs/LLM_HANDOFF.md` (section 12 and later). Go-live checklist: `kiorex-v2/_docs/LAUNCH_PREPARATION_GUIDE.md`.

Run modes: `RM_MODE=simulated` (local development with in-process simulators and a dev sign-in) or `RM_MODE=production` (no simulators; unconfigured PACS, payment and notification providers fail closed; see `apps/api/src/production-adapters.ts`). Demo data: `node scripts/seed-demo.ts`. Gateway token: `node scripts/mint-gateway-token.ts`. Alert rules: `ops/alerts.yml`. Runbooks, diagrams and the list of things only a human, vendor, regulator or counsel can close: `kiorex-v2/_docs/radiology/`.
