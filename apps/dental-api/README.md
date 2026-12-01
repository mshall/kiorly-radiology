# Kiorly Dental API

Node HTTP server over PostgreSQL (row level security on every tenant table), the Kiorly Dental engine (`packages/dental-domain`) and the web workspace (`apps/dental-web`, served at `/app/`).

```bash
# test environment, nothing leaves the system (simulated adapters)
KD_MODE=simulated DATABASE_URL=postgres://… KD_TOKEN_SECRET=<32+ chars> node src/main.ts
npm run seed -w @kiorly/dental-api        # synthetic demo clinic (refuses production)
npm test -w @kiorly/dental-api            # needs PostgreSQL on 5433; browser tests need Playwright and axe-core
```

Docs: `Docs/RUNBOOKS.md`, `ops/alerts.yml` (Prometheus rules, tested against `/metrics`), workspace docs `_docs/dental/` (product guide, diagrams, completion report). Production sign-in is Kiorex Passport OIDC (not integrated: needs the Passport client); the HMAC token and dev sign-in exist for development and staging only.
