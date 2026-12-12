# Patient identity (Kiorly Radiology)

Uses `@kiorly/patient-identity` 0.1.1 (vendored under `vendor/`, dependency of `apps/api`). Code: `apps/api/src/patient-identity.ts`, `registerPatient` in `apps/api/src/setup.ts`, migration `apps/api/migrations/002_patient_identity.sql`.

## Reuse rule (booking intake, `POST /v1/patients`)
An inbound person reuses an existing patient only when:
1. `externalPatientKey` is equal (and the date of birth is the same; otherwise 409 `EXTERNAL_KEY_CONFLICT`), or
2. the National ID blind index is equal and date of birth / sex do not conflict, or
3. the phone is equal AND the full name agrees (two or more tokens, same script, every token equal after engine normalisation) AND the date of birth is the same, with no sex conflict.

Otherwise a new patient is created. The earlier stop is kept: same date of birth and same phone with a different name is 409 `DUPLICATE_SUSPECTED` unless `confirmNotDuplicate` carries a justification (audited). If the phone matched someone else the audit row `SHARED_PHONE_NEW_RECORD` is written (patient keys only). `PATIENT_REUSED` is audited when a patient is reused.

## Match endpoint
`POST /v1/patients/identity/match` (permission `radiology.register`), body `{ name?, phone?, dob?, sex?, nationalId?, patientKey?, workflow? }`. Candidates come from organisation scoped queries on indexed columns (phone hash, National ID blind index, patient key, lower-case name prefix, at most 50) and are ranked with `rankCandidates`. Response: `outcome`, `candidates[]` (`patientKey`, `outcome`, `score`, `reasons` without values, masked name and National ID last 4, birth year) and the completeness of the query under the radiology policy. Phone numbers are stored only as hashes, so the phone is compared by hash.

## National ID
Validated with the EG adapter (`NATIONAL_ID_INVALID`, HTTP 400). Stored as an HMAC blind index (`national_id_hash`, key `RM_IDENTITY_KEY` of 16+ characters, optional env var read in `main.ts`) plus `national_id_last4`. Without the key a National ID is refused with `NATIONAL_ID_NOT_CONFIGURED` (503), never dropped silently. Safe boot: with `NODE_ENV=production` and no usable key the service still starts, logs one warning (no value) and the `/v1/patients/identity/*` routes answer 503 `IDENTITY_NOT_CONFIGURED`; names of all variables are in `.env.example`. Format validation is not government verification.

## Study and patient association guard (migration 002)
- Trigger `exams_patient_guard`: an exam's `patient_key` must equal its booking's `patient_key` (insert and update); trigger `bookings_patient_guard` freezes a booking's patient once an exam exists. Error `EXAM_PATIENT_MISMATCH` (409).
- Trigger `study_refs_guard`: a study reference carries its exam's accession and can never be moved to another exam or accession. Error `STUDY_ASSOCIATION_MISMATCH` (409).
- `ingestStudy` refuses a study UID already associated with another exam (`STUDY_ASSOCIATED_WITH_OTHER_EXAM`, 409) before storing any instance, and the upsert only updates the row of the same exam (previously a second exam could overwrite another exam's reconciliation result).
- Existing study / patient mismatch holds (`PATIENT_MISMATCH` from PACS reconciliation) are unchanged.

## Web: Patients workspace (30 Nov 2026)
`apps/web/public` has a new "Patients" tab (no build, no framework): look up (`POST /v1/patients/identity/match`) with masked candidates, outcome, explainable agree / differ marks and "Use this patient" (fills the booking form), and register (`POST /v1/patients`; the older `DUPLICATE_SUSPECTED` stop shows as a message). EN / AR with RTL, dark mode through `prefers-color-scheme`, 44px targets, live regions, strict CSP (all server text through `textContent`, no inline script or style). `test/web-patients.e2e.test.ts` checks CSP rules, EN/AR key parity and label structure. A one-off browser run (Playwright with axe from another repo, not committed because this repo has no Playwright) found no serious or critical axe issue in en/ar, light/dark.

## Kiorly Passport scan (provider side)
Code: `apps/api/src/kiorly-passport.client.ts`, `passport-scan.ts`, migration `003_passport_scan.sql`.
- **Mode** `KIORLY_PASSPORT_MODE=mock|real` (default `mock`, same code path, tokens `kxhp1.mock.<scenario>.<person>_<nonce>`, scenarios as in the Pharmacy doc). Real mode needs the registered RADIOLOGY partner on Kiorly: `KIORLY_BASE_URL`, `KIORLY_PARTNER_CLIENT_KEY`, `KIORLY_PARTNER_CLIENT_SECRET` (its webhook secret). Radiology has no other Kiorly client, so the request is signed in-house with the same scheme as `signKiorlyRequest` (checked equal to `@kiorly/contracts`; the secret is never sent).
- **Endpoints** (permission `radiology.register`): `POST /v1/patients/identity/passport/redeem {token}`, `GET .../approvals/:id`, `POST .../confirm {action: LINK | CREATE, kiorexPatientRef, patientKey?, draft?}`.
- **Where the ref lives:** new nullable `patients.kiorex_passport_ref` (unique per organisation), NOT `patient_key`: `patient_key` is referenced by bookings, exams and reports and is the key hosts and Kiorly send, so a link must never rewrite it or collide with `externalPatientKey`. A created patient gets a normal `pk_...` key.
- **Never automatic.** Link sets only the ref. Create refuses a silent reuse (`PATIENT_ALREADY_EXISTS`: link instead) and keeps the dob + phone stop (`DUPLICATE_SUSPECTED`). Date of birth is mandatory here: if the patient did not share it, staff enter it.
- Audit rows (`PASSPORT_SCAN_OUTCOME`, `PASSPORT_SCAN_REFUSED`, `PATIENT_PASSPORT_LINKED`, `PATIENT_REGISTERED_FROM_PASSPORT`) hold codes and counts only.

## Gaps
- `sex` is optional at registration (the radiology completeness policy asks for it at level L1; the match response reports it as missing). Make it mandatory when the DICOM worklist integration is built.
- Candidates cannot be compared by phone number, only by hash; a shared phone shows as an agreeing `mobile` reason.
- Integrated departments (host organisation registry through the Patient port) are not touched.
- Thresholds are the engine's uncalibrated defaults.
- Real mode is covered by a stubbed-fetch test only; not run against a live Kiorly.
- No committed Playwright for the new tab (the repo has none).
