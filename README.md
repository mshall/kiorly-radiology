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

Safety statements: clinical AI is disabled; every integration is NOT_VALIDATED; the deployment-default PACS, Pay and notification adapters are simulators and the server refuses to start in any other mode (a tenant can additionally enable its own DICOMweb PACS and Google Drive export behind launch-locked flags: see `_docs/radiology/RAD_PRODUCT_ARCHITECTURE.md`); no deploy, no real device or clinical validation. Synthetic data only.


## PACS (DICOMweb) and Google Drive (1 Dec 2026)
Per-tenant DICOMweb archive (QIDO/WADO/STOW, TLS and mTLS, credentials by secret reference), viewer launch with a read-only proxy, report attach-back as DICOM SR, worklist builder and MPPS mapping; Google Drive export with consent, `drive.file`, resumable upload and disconnect. Local test PACS: `scripts/orthanc-test-env.sh up` (Orthanc in Docker, synthetic data). Drive test mode: `RM_DRIVE_MODE=mock`. Everything is off until the flags `radiology.pacs.dicomweb` and `radiology.drive_sync` are enabled for an organisation. Docs: `_docs/radiology/RAD_PRODUCT_ARCHITECTURE.md`, ADR-098.


## Capability engines (Phase 0 programme, 1 Dec 2026)

Shared runtimes come from `@kiorex/engines` 0.10.0 (ADR-100, vendored in `vendor/`): audit chain (`auditChain`), inbox (`inboxRunner`), outbound outbox state machine (`outboxRunner`, over the vertical-framework `SqlOutboxStore`), flag evaluation (`flagGate`), request stats and SLO (`requestStats`), maker-checker, policy parity. Here live only the storage adapters (`PgAuditStore`, `PgInboxStore`), gates and domain handlers; `test/engine-fitness.test.ts` (P1, D1) fails if engine code is copied again.

Built here in Radiology and Dental, one commit each, all **OFF or permission-gated by default**, tested on a throwaway PostgreSQL (`RM_TEST_ADMIN_URL` / `KD_TEST_ADMIN_URL`, any free port). None is deployed or verified on kx-test (Radiology and Dental have no deploy path), so none meets the plan's full definition of done. Evidence per engine: `_docs/phase0/ENGINE_INTEGRATION_PLAN.md`.

| Engine | Radiology | Dental | Switch |
|---|---|---|---|
| E03 tenant isolation | every route swept as a second tenant, plus a database sweep (RLS or allow-list per table) | same | always on |
| E31 ledger | payment and charge invariants, random sequences, races; CHECK on payments (migration 006) | invoice receipt invariants, races | always on |
| E48 audit chain | checkpoints, verify, seal (007); `GET /v1/audit/chain`, `POST /v1/audit/chain/seal` | same (003) | permission `*.audit.verify`; scheduled tick only with `RM_AUDIT_SEAL_MINUTES` / `KD_AUDIT_SEAL_MINUTES` |
| E50 SLO | `GET /v1/ops/slo`, burn-rate gauges and alerts | same | platform admin only |
| E02 parity | policy-engine parity, route-policy coverage | same | tests only |
| E46 inbox and E18 consumer | inbound inbox, retry, dead letter, audited replay (shared `SqlInboxStore`); Clinic referral consumer (008) with accept by consent token and cancel/supersede/consent-revocation races (013); `PatientConsentRevoked` | same engine (007): `PatientConsentRevoked` revokes the patient-app link | flags `radiology.inbound_inbox` / `dental.marketplace`, permissions `*.inbox.*`, `RM_INBOX_TICK=on` / `KD_INBOX_TICK=on` |
| E46 outbound | signed (Kiorly webhook HMAC), contract-validated delivery of the two event types Kiorex accepts; leased dispatch; `GET /v1/outbound/events`, audited replay | events stay local (no Kiorex receiver) | `RM_KIOREX_WEBHOOK_URL`, `RM_KIOREX_CLIENT_KEY`, `KX_SECRET_RADIOLOGY_WEBHOOK` (all three, else off) |
| Contracts | pinned `@kiorex/contracts` 1.36.0; the tests set `KX_CONTRACT_STRICT=1` so every emitted event is validated at its emission site | same | tests only |
| E2E | `npm run e2e:stack` (E2E_ADMIN_URL = a private Postgres): both APIs as real processes, signature-verifying Kiorex stand-in, 29 checks | included | synthetic only |
| E22 rule approval | screening rules need a second credentialed clinician (009) | not built | flag `radiology.safety.rule_approval` |
| E14 queue | waiting-room queue with aging (010) | same (004) | flags `radiology.queue`, `dental.queue` |
| E13 scheduling | invariants and race fixes | invariants and race fixes (dentist lock) | always on |
| E17 release parity | parity suite with the Lab release rules | n/a | tests only |

Provider wiring (shared provider layer and host `@kiorex/engines` 0.10.0, `providers.ProviderHost`; every family OFF behind a launch-locked flag, **FIXTURE_TESTED only, no real provider contacted**; per-clinic mode `simulated | sandbox | live` and adapter via `PUT /v1/providers/:family`, secrets only as `env:NAME` references): E45 PACS study query and viewer link (`radiology.provider_pacs`, the tenant DICOMweb integration is unchanged), E47 upload malware scan, fail closed, in prod only a LIVE scan counts (`radiology.upload_scan`, `dental.upload_scan`), E34 insurance eligibility and claim (`radiology.provider_insurance`, `dental.provider_insurance`; a simulated payer answer never moves a payment or claim), E38 push for critical findings (`radiology.provider_push`; a simulated push is not a delivery). Needs from outside: a PACS reachable over a private link with credentials and allow-list, a clamd or scanner service and its socket transport, each insurer's specification and sandbox, Firebase / Expo / APNs credentials.

Not built, and why: E47 live scanning (a real scanner and a TCP transport are deployment items), E45 live PACS and FHIR conformance (needs a vendor PACS), E15 order contract (needs a cross-product contract version), E10 merge and unmerge (clinical review of merge rules; Radiology already uses the identity engine for matching), E38 and E30 providers (vendor contracts), shared room resource model (scheduling design decision), report revocation (clinical governance decision).

Run the engine suites against a local database: `docker run -d -p 55437:5432 -e POSTGRES_PASSWORD=postgres postgres:17`, then `RM_TEST_ADMIN_URL=postgres://postgres:postgres@localhost:55437/postgres KD_TEST_ADMIN_URL=postgres://postgres:postgres@localhost:55437/postgres npm test`.

---

## Status and documentation (1 Dec 2026)

Radiology (RM), Dental (DM) and the Vertical Framework.

| Area | Status |
|---|---|
| Radiology RIS: referral, booking and drag-to-reschedule calendar, modality worklist and MPPS, acquisition, QC, reporting (templates, peer review, sign, release, addendum, critical results), sealed report with public verification, consented sharing, patient-app endpoints, billing hooks and invoices, KPIs, notifications, onboarding, demo seed, ops metrics and alerts; web console EN/AR RTL light/dark; Edge Gateway core | **BUILT** (tests in `RAD_STATUS.md`); clinical AI disabled; PACS, Drive, notification provider, payments, modalities, e-signature **UNVERIFIED** (see `RAD_STATUS.md`) |
| PACS over DICOMweb (QIDO, WADO, STOW, TLS, mTLS, viewer proxy, DICOM SR attach-back, MWL/MPPS builders) | **FIXTURE_TESTED** against a local Orthanc 1.13.1 with synthetic data; **OFF** (`radiology.pacs.dicomweb`) |
| Google Drive export | **FIXTURE_TESTED** against a mock server only; **OFF** (`radiology.drive_sync`, `RM_DRIVE_MODE=off|mock|real`) |
| Real Google OAuth, vendor PACS, real modality, KMS-backed secret store | **UNVERIFIED**; `RM_SECRETS_KEY` and `RM_IDENTITY_KEY` needed before enablement |
| Referral intake from the Clinic | contracts 1.19.0 events **BUILT** on the Clinic side |
| Dental (KDE): engine, API, web workspace (odontogram, perio, plans, consents, chairs, billing, sterilization, lab), staff app module, patient plan and visits | **BUILT** as a production product, manifest **BETA**, `dental.*` flags **OFF** (ADR-095); consent wording, GDN1 and GDN2, Passport client, messaging provider **UNVERIFIED** (`_docs/dental/DENTAL_STATUS.md`) |
| Patient results path (Radiology side `/v1/me/reports*`) | **BUILT**; the Kiorex proxy and patient app screens are **BUILT** with a **MOCK** port (`_docs/radiology/RAD_PRODUCT_ARCHITECTURE.md` section 8) |
| Diagram sets (architecture, sequence, state machine, ER, deployment, swimlane) | Radiology and Dental, rendered with the Mermaid CLI 1 Dec 2026 (`_docs/handbook/02_Architecture_and_Diagrams.md` section 8) |

Run and test: see the sections above.

Labels: **BUILT** (code and tests pushed), **FIXTURE_TESTED** (local mocks or fixtures only), **SIMULATED** (built-in simulator), **OFF** (flag or mode keeps it disabled), **UNVERIFIED** (needs a human, vendor, regulator or counsel). Nothing is deployed from this programme. Diagram atlas (system, eRx, Lab, Radiology, provider config, identity, environments): `kiorex-v2/_docs/handbook/02_Architecture_and_Diagrams.md`. Handoff and remaining work: `kiorex-v2/_docs/LLM_HANDOFF.md` (section 12 and later). Go-live checklist: `kiorex-v2/_docs/LAUNCH_PREPARATION_GUIDE.md`.

Run modes: `RM_MODE=simulated` (local development with in-process simulators and a dev sign-in) or `RM_MODE=production` (no simulators; unconfigured PACS, payment and notification providers fail closed; see `apps/api/src/production-adapters.ts`). Demo data: `node scripts/seed-demo.ts`. Gateway token: `node scripts/mint-gateway-token.ts`. Alert rules: `ops/alerts.yml`. Runbooks, diagrams and the list of things only a human, vendor, regulator or counsel can close: `kiorex-v2/_docs/radiology/`.
