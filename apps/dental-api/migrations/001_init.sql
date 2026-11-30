-- Kiorly Dental engine API: initial schema (additive, expand-only). Row level security on every tenant table. Synthetic data only in tests.
create extension if not exists btree_gist;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'kd_app') then create role kd_app nologin; end if;
end $$;

create table organizations (
  id text primary key, name text not null, country text not null default 'EG',
  structure text not null check (structure in ('INDEPENDENT_ORGANIZATION','INTEGRATED_DEPARTMENT')),
  kiorex text not null default 'DISCONNECTED' check (kiorex in ('CONNECTED','DISCONNECTED')),
  host_verticals text[] not null default '{}',
  marketplace_enabled boolean not null default false,
  created_at timestamptz not null default now()
);
-- Resolved flags for the organisation. A flag with no row is OFF. Only keys of the dental manifest are ever stored.
create table flag_state (
  org_id text not null references organizations(id), key text not null, enabled boolean not null,
  gate_evidence text, updated_by text not null, updated_at timestamptz not null default now(), primary key (org_id, key)
);
create table entitlements (
  org_id text not null references organizations(id), key text not null, granted boolean not null,
  granted_by text not null, updated_at timestamptz not null default now(), primary key (org_id, key)
);
-- Layered configuration (MARKET then ORGANIZATION; defaults live in code). Append-only: every change is a new version, rollback is a new version too.
create table config (
  org_id text not null references organizations(id), key text not null, layer text not null check (layer in ('MARKET','ORGANIZATION')),
  version int not null, value jsonb not null, created_by text not null, reason text not null, created_at timestamptz not null default now(),
  primary key (org_id, key, layer, version)
);
create table patients (
  org_id text not null references organizations(id), patient_ref text not null, dob date not null,
  created_at timestamptz not null default now(), primary key (org_id, patient_ref)
);
create table exams (
  org_id text not null references organizations(id), id text not null, chart_id text not null, version int not null, patient_ref text not null,
  status text not null check (status in ('DRAFT','SIGNED')), dentition text not null, findings jsonb not null default '{}', seal text,
  meta jsonb not null, rv int not null default 1, created_at timestamptz not null default now(),
  primary key (org_id, id), unique (org_id, chart_id, version)
);
create table perio_charts (
  org_id text not null references organizations(id), id text not null, chart_id text not null, version int not null, patient_ref text not null,
  status text not null check (status in ('DRAFT','SIGNED')), findings jsonb not null default '{}', seal text,
  meta jsonb not null, rv int not null default 1, created_at timestamptz not null default now(),
  primary key (org_id, id), unique (org_id, chart_id, version)
);
create table plans (
  org_id text not null references organizations(id), id text not null, patient_ref text not null, clinical_state text not null,
  plan jsonb not null, rv int not null default 1, applied_keys jsonb not null default '[]', created_at timestamptz not null default now(),
  primary key (org_id, id)
);
create table work_orders (
  org_id text not null references organizations(id), id text not null, patient_ref text not null, state text not null,
  work_order jsonb not null, rv int not null default 1, applied_keys jsonb not null default '[]', created_at timestamptz not null default now(),
  primary key (org_id, id)
);
create table sterilizer_cycles (
  org_id text not null references organizations(id), id text not null, sterilizer_id text not null, cycle_number int not null,
  cycle jsonb not null, decision text not null, reasons jsonb not null default '[]', recalled boolean not null default false,
  recall jsonb, created_at timestamptz not null default now(),
  primary key (org_id, id), unique (org_id, sterilizer_id, cycle_number)
);
create table instrument_packs (
  org_id text not null references organizations(id), id text not null, cycle_id text not null, pack jsonb not null,
  created_at timestamptz not null default now(), primary key (org_id, id)
);
create table chairs (
  org_id text not null references organizations(id), id text not null, branch_id text not null, label text not null,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','MAINTENANCE','OUT_OF_SERVICE')), capabilities jsonb not null default '[]',
  primary key (org_id, id)
);
-- `during` includes the turnover tail, so the database itself refuses overlapping use of one chair, even under concurrency.
create table chair_bookings (
  org_id text not null references organizations(id), id text not null, chair_id text not null, starts_at timestamptz not null, ends_at timestamptz not null,
  turnover_minutes int not null default 0, during tstzrange not null, active boolean not null default true,
  primary key (org_id, id),
  exclude using gist (org_id with =, chair_id with =, during with &&) where (active)
);
create table equipment (
  org_id text not null references organizations(id), id text not null, branch_id text not null, kind text not null, serial text not null,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','MAINTENANCE','OUT_OF_SERVICE')), next_service_due timestamptz, radiation_licence_ref text,
  primary key (org_id, id)
);
create table imaging_requests (
  org_id text not null references organizations(id), id text not null, patient_ref text not null, route text not null,
  state text not null check (state in ('REQUESTED','REFERRED','PENDING_REFERRAL')), request jsonb not null, referral_ref text, last_error text, attempts int not null default 0,
  created_at timestamptz not null default now(), primary key (org_id, id)
);
create table imaging_studies (
  org_id text not null references organizations(id), study_uid text not null, patient_ref text not null, modality text not null,
  taken_at timestamptz not null, teeth jsonb not null default '[]', accession text, primary key (org_id, study_uid)
);
create table commands (
  org_id text not null, key text not null, req_hash text not null, result jsonb not null, created_at timestamptz not null default now(), primary key (org_id, key)
);
create table outbox (
  id bigserial primary key, org_id text not null, idempotency_key text not null, event jsonb not null,
  status text not null default 'PENDING' check (status in ('PENDING','SENT','DEAD')),
  attempts int not null default 0, next_attempt_at timestamptz not null default now(), last_error text, unique (org_id, idempotency_key)
);
create table audit_log (
  id bigserial primary key, org_id text not null, actor text not null, action text not null, entity text not null,
  entity_id text not null, detail jsonb not null default '{}', at timestamptz not null default now(),
  prev_hash text not null, hash text not null
);
create function audit_immutable() returns trigger language plpgsql as $$
begin raise exception 'audit_log is append-only'; end $$;
create trigger audit_no_update before update or delete on audit_log for each row execute function audit_immutable();
create trigger audit_no_truncate before truncate on audit_log for each statement execute function audit_immutable();

do $$ declare t text; begin
  foreach t in array array['flag_state','entitlements','config','patients','exams','perio_charts','plans','work_orders','sterilizer_cycles','instrument_packs','chairs','chair_bookings','equipment','imaging_requests','imaging_studies','commands','outbox','audit_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
  end loop;
end $$;
alter table organizations enable row level security;
create policy tenant_isolation on organizations using (id = current_setting('app.org_id', true)) with check (id = current_setting('app.org_id', true));
grant usage on schema public to kd_app;
grant select, insert, update on all tables in schema public to kd_app;
grant usage, select on all sequences in schema public to kd_app;
revoke update, delete on audit_log from kd_app;
