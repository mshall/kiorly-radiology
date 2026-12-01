# Kiorly Dental API: runbooks

Audience: the on-call engineer and the clinical lead. Nothing here deploys anything; deploys are run by the deploy session from clean clones. Synthetic data only in tests and demos. Last updated 1 Dec 2026.

## Run it

| What | How |
|---|---|
| Start (test environments) | `KD_MODE=simulated DATABASE_URL=… KD_TOKEN_SECRET=<32+ chars> node src/main.ts`. It refuses to start without a token secret and without `KD_MODE=simulated` (the real Radiology, messaging and eRx adapters are not wired; nothing silently falls back). |
| Migrate | Automatic on start, forward only, additive (`migrations/*.sql`). Never edit an applied file; add a new one. |
| Health | `GET /healthz` (process), `GET /readyz` (database reachable, returns 503 when not), `GET /metrics` (Prometheus, needs `KD_METRICS_TOKEN` or loopback). |
| Logs | One JSON line per request: time, method, route pattern, status, milliseconds, organisation. No body, no query string, no patient id. |
| Web workspace | `/app/` on the same port (strict CSP). |
| Demo data | `npm run seed -w @kiorly/dental-api` against a TEST database. Refuses `NODE_ENV=production`. |

## api down

1. `curl -s :4700/readyz`. 503 means the database is unreachable: check the database first (`pg_isready`), then the connection string secret.
2. Process crash loop: read the first error line. A missing `KD_TOKEN_SECRET` or `KD_MODE` is a configuration error, not a bug.
3. Migrations failing: the transaction rolls back and the process exits; fix forward with a new migration, never by editing data by hand.
4. After recovery check `GET /v1/audit` for the clinic: `chainValid` must be true.

## error rate

Look at the `kd_http_requests_total{class="5xx"}` routes. 4xx are expected business answers (conflict, consent required, price missing) and are not alerts. A 5xx always has a stack trace in the log; the message never contains patient data. Roll back the release if the rate started with a deploy.

## latency

p95 above one second. Usual causes: the reports route over a very long date range (the API caps appointment ranges at 62 days; reports are bounded by the date filter), a missing index after a data growth, or the database pool (10 connections) saturated. Check `pg_stat_activity` for long transactions. The imaging port call has a 5 second timeout and never rolls the request back.

## outbox

Events are written in the same transaction as the change and delivered later. Payloads carry ids, codes and hashes only.

- **Pending growing**: the dispatcher is not running or the receiver is down. Events are safe; they retry with exponential backoff (up to 8 attempts).
- **Dead letters** (`kd_outbox_dead`): inspect `select id, last_error from outbox where status='DEAD'`, fix the cause, then set the row back to `PENDING` with `next_attempt_at = now()`. Consumers de-duplicate on `idempotency_key`, so a replay is safe.
- A disconnected organisation keeps events local (`last_error='LOCAL_ONLY'`): this is normal, not a fault.

## reminders

Reminders are created when a visit is booked (24 hours and 2 hours before) or when staff press Remind on a recall. They are sent by calling `POST /v1/reminders/run` (admin) on a schedule, for example every five minutes per organisation; the endpoint is idempotent.

- With the simulated notifier nothing leaves the system.
- With a real provider the `dental.messaging` flag must be on, otherwise the reminder is marked `SKIPPED` with reason `MESSAGING_FLAG_OFF`; it is never lost silently.
- A patient who has not agreed to messages is never messaged (`SKIPPED`, `NO_OPT_IN`).
- Failures retry with backoff and become `FAILED` after five attempts (alert `DentalRemindersFailing`).

## sterilization recall

A failed biological indicator marks every instrument pack from the cycles since the last passing indicator as recalled, blocks their use, and lists the exposed visits.

1. Page the clinical lead and the infection-control officer. This is a patient-safety event, not an IT incident.
2. Open Sterilization in the workspace: recalled cycles and packs are shown. `GET /v1/sterilizer-cycles/:id/recall` lists the exposed visits (ids only).
3. Quarantine the physical packs. The software already refuses to use them; it cannot find a pack that was not scanned.
4. The clinic decides about patient notification under its own protocol. The software records, it does not decide.

## sterilization held

A cycle is held when it did not meet the clinic's approved policy or its biological indicator is still pending. Nothing is released automatically. The infection-control officer records the indicator result or repeats the cycle. If no policy is configured at all, every cycle is held: configure the policy first (Settings, Sterilization policy).

## Onboard a clinic

1. Platform admin: Platform, Onboard (or `POST /v1/admin/onboard`). This creates the organisation, grants the standard add-ons, and adds the starter consent forms as DRAFTS.
2. The master flag `dental.enabled` is switched on only with a gate reference (GDN1, the clinical safety review by a credentialed dentist). The reference comes from the founder or the control plane. Support staff never invent one.
3. Clinic admin works through Settings, Readiness: chairs, fee schedule, autoclave, consent forms approved by the clinic's counsel (the approval records the review reference), the infection-control policy approved by the officer.
4. Patients can be registered at any time; clinical writes need `dental.enabled`.

## Back up and restore

PostgreSQL logical backups of the dental database (`pg_dump`) at least daily plus WAL archiving where available. Restore into a new database, start the API against it, check `GET /v1/audit` (`chainValid`), then switch traffic. The audit table is append-only (no update or delete for the application role); a restore never rewrites it. Restore drills: run the seed against a scratch database, dump it, restore it, run the test suite's isolation checks.

## Configuration changes and rollback

Settings are versioned with the reason and the person. Rolling back creates a new version with the old values; history is never deleted. Sterilization policy, guardian-consent age and perio thresholds are clinical or legal decisions: change them only on the named person's instruction.

## Suspected cross-tenant exposure

1. Treat as a security incident: stop the API, preserve logs.
2. Row level security protects every tenant table, and the application role cannot delete audit or clinical rows. Run the isolation tests (`apps/dental-api/test/billing.e2e.test.ts`, "tenant isolation") against a copy.
3. Check `audit_log` for the actor and entities; reads of notes, consents, prescriptions, patients and attachments are audited.
4. Notification duties are the founder's and counsel's decision.

## Patient request: export or correction

Signed records are never edited: corrections are amendments or addenda with a reason. An export is produced by the clinic from the patient's chart (printable consents, prescription records and invoices; CSV of invoices for the accountant). Deletion and retention periods are a legal decision of the clinic's counsel and are not automated here.

## Rotate the token secret

Set a new `KD_TOKEN_SECRET` and restart; staff sign in again. Production sign-in is Kiorex Passport OIDC (not yet integrated: needs the Passport client registered by the founder); the HMAC token is the development and staging mechanism.
