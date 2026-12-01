# Kiorly Dental API

Node HTTP server over PostgreSQL (row level security on every tenant table), the Kiorly Dental engine (`packages/dental-domain`) and the web workspace (`apps/dental-web`, served at `/app/`).

```bash
# test environment, nothing leaves the system (simulated adapters)
KD_MODE=simulated DATABASE_URL=postgres://… KD_TOKEN_SECRET=<32+ chars> node src/main.ts
npm run seed -w @kiorly/dental-api        # synthetic demo clinic (refuses production)
npm test -w @kiorly/dental-api            # needs PostgreSQL (KD_TEST_ADMIN_URL, default :5433); browser tests need Playwright and axe-core
```

Docs: `Docs/RUNBOOKS.md`, `ops/alerts.yml` (Prometheus rules, tested against `/metrics`), workspace docs `_docs/dental/` (product guide, diagrams, completion report). Production sign-in is Kiorex Passport OIDC (not integrated: needs the Passport client); the HMAC token and dev sign-in exist for development and staging only.

Engines (Phase 0, all permission-gated or flag OFF): tenant isolation sweep, ledger invariants, audit-chain checkpoints (`GET /v1/audit/chain`, `POST /v1/audit/chain/seal`, permission `dental.audit.verify`, scheduled only with `KD_AUDIT_SEAL_MINUTES`), SLOs (`GET /v1/ops/slo`, platform admin only), policy parity and route coverage, waiting-room queue (flag `dental.queue`, permission `dental.queue.manage`, local day in Africa/Cairo), scheduling invariants (per-dentist and per-chair locks). Table in the repository README.
