-- R06 patient and referrer uploads (4 Dec 2026, additive widening): sources PATIENT_UPLOAD and REFERRER_UPLOAD, review states PENDING_REVIEW and REJECTED,
-- and who reviewed. An upload is stored in the PACS only after a type check and a verified-clean malware scan, and is linked to the patient only after
-- reception reviews it.
alter table outside_studies drop constraint if exists outside_studies_source_check;
alter table outside_studies add constraint outside_studies_source_check check (source in ('CD','REFERRER','OTHER_MEDIA','PATIENT_UPLOAD','REFERRER_UPLOAD'));
alter table outside_studies drop constraint if exists outside_studies_state_check;
alter table outside_studies add constraint outside_studies_state_check check (state in ('IMPORTING','IMPORTED','ABANDONED','PENDING_REVIEW','REJECTED'));
alter table outside_studies add column if not exists uploaded_by_kind text;
alter table outside_studies add column if not exists reviewed_by text;
alter table outside_studies add column if not exists review_note text;
alter table outside_studies add column if not exists reviewed_at timestamptz;
