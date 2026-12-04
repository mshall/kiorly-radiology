-- S03 digital intake (4 Dec 2026, additive; wave 2 wc-radiology) on the shared KVF forms engine (contracts 1.56.0 form-template / form-submission /
-- FormSubmitted). Wording is written by the centre; a form that is signed is published only with the legal-review reference. Answers stay here; events carry
-- only the answers digest.
create table if not exists form_templates (
  org_id text not null, template_ref text not null, version int not null, kind text not null, title jsonb not null, fields jsonb not null,
  requires_signature boolean not null default false, status text not null check (status in ('DRAFT','PUBLISHED','RETIRED')),
  approved_by text, legal_review_ref text, published_at timestamptz, created_by text not null, created_at timestamptz not null default now(),
  primary key (org_id, template_ref, version)
);
alter table form_templates enable row level security;
create policy tenant_isolation on form_templates using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on form_templates to rm_app;
create table if not exists form_submissions (
  org_id text not null, id text not null, template_ref text not null, template_version int not null, patient_key text not null, exam_id text,
  channel text not null check (channel in ('PATIENT_APP','KIOSK','STAFF')), answers jsonb not null, answers_sha256 text not null, signature jsonb,
  supersedes text, submitted_by text not null, submitted_at timestamptz not null, primary key (org_id, id)
);
create index if not exists form_submissions_patient on form_submissions (org_id, patient_key, template_ref, submitted_at desc);
alter table form_submissions enable row level security;
create policy tenant_isolation on form_submissions using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert on form_submissions to rm_app;
