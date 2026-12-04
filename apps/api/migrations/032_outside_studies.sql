-- R06 outside imaging import (4 Dec 2026, additive; wave 2 wc-radiology): a study the patient brings (CD/DVD) imported by reception into the centre's PACS
-- under an outside accession, linked to the patient here after an identity check; the DICOM header is kept as received.
create table if not exists outside_studies (
  org_id text not null, id text not null, patient_key text not null, accession text not null, source text not null check (source in ('CD','REFERRER','OTHER_MEDIA')),
  origin_institution text, study_date date, modality text not null, description text, study_instance_uid text not null,
  identity_method text not null, consent_ref text not null, state text not null check (state in ('IMPORTING','IMPORTED','ABANDONED')),
  instance_count int not null default 0, duplicate_count int not null default 0, started_by text not null, started_at timestamptz not null, completed_at timestamptz,
  primary key (org_id, id), unique (org_id, accession), unique (org_id, study_instance_uid)
);
create index if not exists outside_studies_patient on outside_studies (org_id, patient_key, study_date desc);
alter table outside_studies enable row level security;
drop policy if exists tenant_isolation on outside_studies;
create policy tenant_isolation on outside_studies using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on outside_studies to rm_app;
