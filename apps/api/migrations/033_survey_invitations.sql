-- S08 shared Kiorex survey page (contracts 1.63.0; 4 Dec 2026, additive): one opaque survey reference per completed visit, carried in the sv1 token the
-- review invitation links to; Kiorex sends the answer back to POST /vertical/v1/surveys/{surveyRef}/responses.
create table if not exists survey_invitations (
  org_id text not null, survey_ref text not null, booking_id text not null, patient_key text not null, expires_at timestamptz not null, created_at timestamptz not null,
  primary key (org_id, survey_ref), unique (org_id, booking_id)
);
alter table survey_invitations enable row level security;
drop policy if exists tenant_isolation on survey_invitations;
create policy tenant_isolation on survey_invitations using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert on survey_invitations to rm_app;
