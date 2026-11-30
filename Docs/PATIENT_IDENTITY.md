# Patient identity (Kiorly Radiology)

Uses `@kiorex/patient-identity` 0.1.0 (vendored: `vendor/kiorex-patient-identity-0.1.0.tgz`, dependency of `apps/api`). Code: `apps/api/src/patient-identity.ts`, `registerPatient` in `apps/api/src/setup.ts`, migration `apps/api/migrations/002_patient_identity.sql`.

## Reuse rule (booking intake, `POST /v1/patients`)
An inbound person reuses an existing patient only when:
1. `externalPatientKey` is equal (and the date of birth is the same; otherwise 409 `EXTERNAL_KEY_CONFLICT`), or
2. the National ID blind index is equal and date of birth / sex do not conflict, or
3. the phone is equal AND the full name agrees (two or more tokens, same script, every token equal after engine normalisation) AND the date of birth is the same, with no sex conflict.

Otherwise a new patient is created. The earlier stop is kept: same date of birth and same phone with a different name is 409 `DUPLICATE_SUSPECTED` unless `confirmNotDuplicate` carries a justification (audited). If the phone matched someone else the audit row `SHARED_PHONE_NEW_RECORD` is written (patient keys only). `PATIENT_REUSED` is audited when a patient is reused.

## Match endpoint
`POST /v1/patients/identity/match` (permission `radiology.register`), body `{ name?, phone?, dob?, sex?, nationalId?, patientKey?, workflow? }`. Candidates come from organisation scoped queries on indexed columns (phone hash, National ID blind index, patient key, lower-case name prefix, at most 50) and are ranked with `rankCandidates`. Response: `outcome`, `candidates[]` (`patientKey`, `outcome`, `score`, `reasons` without values, masked name and National ID last 4, birth year) and the completeness of the query under the radiology policy. Phone numbers are stored only as hashes, so the phone is compared by hash.

## National ID
Validated with the EG adapter (`NATIONAL_ID_INVALID`, HTTP 400). Stored as an HMAC blind index (`national_id_hash`, key `RM_IDENTITY_KEY` of 16+ characters, optional env var read in `main.ts`) plus `national_id_last4`. Without the key a National ID is refused with `NATIONAL_ID_NOT_CONFIGURED` (422), never dropped silently. Format validation is not government verification.

## Study and patient association guard (migration 002)
- Trigger `exams_patient_guard`: an exam's `patient_key` must equal its booking's `patient_key` (insert and update); trigger `bookings_patient_guard` freezes a booking's patient once an exam exists. Error `EXAM_PATIENT_MISMATCH` (409).
- Trigger `study_refs_guard`: a study reference carries its exam's accession and can never be moved to another exam or accession. Error `STUDY_ASSOCIATION_MISMATCH` (409).
- `ingestStudy` refuses a study UID already associated with another exam (`STUDY_ASSOCIATED_WITH_OTHER_EXAM`, 409) before storing any instance, and the upsert only updates the row of the same exam (previously a second exam could overwrite another exam's reconciliation result).
- Existing study / patient mismatch holds (`PATIENT_MISMATCH` from PACS reconciliation) are unchanged.

## Gaps
- No web form: the web app is a static page without a patient registration screen, so there is no "possible existing patients" panel yet (the endpoint is ready).
- `sex` is optional at registration (the radiology completeness policy asks for it at level L1; the match response reports it as missing). Make it mandatory when the DICOM worklist integration is built.
- Candidates cannot be compared by phone number, only by hash; a shared phone shows as an agreeing `mobile` reason.
- Integrated departments (host organisation registry through the Patient port) are not touched.
- Thresholds are the engine's uncalibrated defaults.
