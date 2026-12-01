-- Kiorly Dental practice layer: additive only (new tables and nullable or defaulted columns). Row level security on every tenant table.
alter table patients add column profile jsonb;
alter table patients add column profile_rv int not null default 1;

create table appointments (
  org_id text not null references organizations(id), id text not null, patient_ref text not null, chair_id text not null, dentist_id text not null,
  starts_at timestamptz not null, ends_at timestamptz not null, state text not null, appointment jsonb not null, rv int not null default 1,
  created_at timestamptz not null default now(), primary key (org_id, id)
);
create index appointments_day on appointments(org_id, starts_at);
create index appointments_patient on appointments(org_id, patient_ref, starts_at);

create table notes (
  org_id text not null references organizations(id), id text not null, patient_ref text not null, status text not null check (status in ('DRAFT','SIGNED')),
  note jsonb not null, rv int not null default 1, created_at timestamptz not null default now(), primary key (org_id, id)
);
create index notes_patient on notes(org_id, patient_ref, created_at);

create table consent_templates (
  org_id text not null references organizations(id), id text not null, kind text not null, version int not null, status text not null check (status in ('DRAFT','APPROVED','RETIRED')),
  template jsonb not null, rv int not null default 1, created_at timestamptz not null default now(), primary key (org_id, id)
);
create table consents (
  org_id text not null references organizations(id), id text not null, patient_ref text not null, template_id text not null, kind text not null,
  consent jsonb not null, withdrawn boolean not null default false, created_at timestamptz not null default now(), primary key (org_id, id)
);
create index consents_patient on consents(org_id, patient_ref);

create table prescriptions (
  org_id text not null references organizations(id), id text not null, patient_ref text not null, status text not null,
  rx jsonb not null, rv int not null default 1, created_at timestamptz not null default now(), primary key (org_id, id)
);
create table attachments (
  org_id text not null references organizations(id), id text not null, patient_ref text not null, kind text not null, filename text not null, mime text not null,
  size_bytes int not null, sha256 text not null, teeth jsonb not null default '[]', appointment_id text, exam_id text, study_uid text, caption text,
  data bytea not null, created_by text not null, created_at timestamptz not null default now(), archived_at timestamptz, archive_reason text,
  primary key (org_id, id)
);
create index attachments_patient on attachments(org_id, patient_ref, created_at);

create table org_counters (org_id text not null references organizations(id), name text not null, value int not null default 0, primary key (org_id, name));
create table invoices (
  org_id text not null references organizations(id), id text not null, number text not null, patient_ref text not null, plan_id text, status text not null,
  invoice jsonb not null, rv int not null default 1, created_at timestamptz not null default now(), primary key (org_id, id), unique (org_id, number)
);
create index invoices_patient on invoices(org_id, patient_ref, created_at);
create table payers (org_id text not null references organizations(id), id text not null, name text not null, active boolean not null default true, notes text, primary key (org_id, id));
create table coverage (
  org_id text not null references organizations(id), patient_ref text not null, payer_id text not null, member_id text not null, policy_no text, valid_to date, relation text not null default 'SELF',
  primary key (org_id, patient_ref, payer_id)
);
create table claims (
  org_id text not null references organizations(id), id text not null, invoice_id text not null, patient_ref text not null, state text not null, claim jsonb not null,
  rv int not null default 1, created_at timestamptz not null default now(), primary key (org_id, id)
);
create table recalls (
  org_id text not null references organizations(id), id text not null, patient_ref text not null, kind text not null, due_on date not null, state text not null,
  recall jsonb not null, rv int not null default 1, created_at timestamptz not null default now(), primary key (org_id, id)
);
create index recalls_due on recalls(org_id, due_on);
create table reminders (
  org_id text not null references organizations(id), id text not null, patient_ref text not null, appointment_id text, recall_id text, kind text not null, channel text not null,
  locale text not null, scheduled_for timestamptz not null, state text not null check (state in ('PENDING','SENT','FAILED','SKIPPED')), reason text, attempts int not null default 0,
  provider_ref text, sent_at timestamptz, created_at timestamptz not null default now(), primary key (org_id, id)
);
create index reminders_due on reminders(org_id, state, scheduled_for);
create table specialty_records (
  org_id text not null references organizations(id), id text not null, patient_ref text not null, kind text not null check (kind in ('ENDO','IMPLANT','ORTHO','PEDIATRIC','SURGERY')),
  state text, data jsonb not null, rv int not null default 1, created_at timestamptz not null default now(), primary key (org_id, id)
);
create index specialty_patient on specialty_records(org_id, patient_ref, kind);
create table patient_links (
  org_id text not null references organizations(id), kiorex_user_ref text not null, patient_ref text not null, linked_at timestamptz not null default now(), revoked_at timestamptz,
  primary key (org_id, kiorex_user_ref, patient_ref)
);
create table link_codes (
  org_id text not null references organizations(id), code_hash text not null, patient_ref text not null, expires_at timestamptz not null, used_at timestamptz, created_by text not null, primary key (org_id, code_hash)
);

do $$ declare t text; begin
  foreach t in array array['appointments','notes','consent_templates','consents','prescriptions','attachments','org_counters','invoices','payers','coverage','claims','recalls','reminders','specialty_records','patient_links','link_codes'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
  end loop;
end $$;
grant select, insert, update on all tables in schema public to kd_app;
grant usage, select on all sequences in schema public to kd_app;
revoke update, delete on audit_log from kd_app;
-- signed notes and given consents are never deleted: the application role has no delete privilege at all (grants above are select, insert, update).
