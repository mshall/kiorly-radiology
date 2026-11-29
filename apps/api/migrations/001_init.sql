-- Kiorly Radiology: initial schema (additive, expand-only). Synthetic data only in tests.
create extension if not exists btree_gist;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'rm_app') then create role rm_app nologin; end if;
end $$;

create table organizations (
  id text primary key,
  name text not null,
  country text not null default 'EG',
  structure text not null check (structure in ('INDEPENDENT_ORGANIZATION','INTEGRATED_DEPARTMENT')),
  kiorex text not null default 'DISCONNECTED' check (kiorex in ('CONNECTED','DISCONNECTED')),
  host_verticals text[] not null default '{}',
  marketplace_enabled boolean not null default false,
  org_code text not null unique check (org_code ~ '^[A-Z0-9]{2,6}$'),
  accession_seq bigint not null default 0,
  created_at timestamptz not null default now()
);
create table branches (
  id text primary key, org_id text not null references organizations(id),
  name text not null, marketplace_enabled boolean not null default false
);
create table departments (
  id text primary key, org_id text not null references organizations(id),
  branch_id text not null references branches(id), type text not null, name text not null,
  marketplace_enabled boolean not null default false
);
create table services (
  id text primary key, org_id text not null references organizations(id),
  department_id text not null references departments(id), modality text not null,
  code text not null, name_en text not null, name_ar text not null default '',
  price_minor bigint not null check (price_minor >= 0), marketplace_enabled boolean not null default false,
  unique (org_id, code)
);
create table config_versions (
  org_id text not null references organizations(id), key text not null, version int not null,
  value jsonb not null, created_by text not null, reason text, created_at timestamptz not null default now(),
  primary key (org_id, key, version)
);
create table patients (
  id text primary key, org_id text not null references organizations(id), patient_key text not null,
  full_name text not null, dob date not null, phone_hash text not null, created_at timestamptz not null default now(),
  unique (org_id, patient_key)
);
create index on patients (org_id, dob, phone_hash);

create table referrals (
  id text primary key, issuer_org_id text not null, claimed_org_id text,
  reference_hash text unique, version int not null, trust text not null,
  state text not null, state_version int not null, applied_keys jsonb not null default '[]', history jsonb not null default '[]',
  record jsonb not null, created_at timestamptz not null default now()
);
create index on referrals (claimed_org_id);

create table bookings (
  id text primary key, org_id text not null references organizations(id), branch_id text not null, department_id text not null,
  service_id text not null, modality text not null, patient_key text not null, referral_id text, referral_item_id text,
  channel text not null default 'DIRECT' check (channel in ('DIRECT','KIOREX')),
  state text not null, state_version int not null, applied_keys jsonb not null default '[]', history jsonb not null default '[]',
  starts_at timestamptz, ends_at timestamptz, created_at timestamptz not null default now()
);
create table equipment (
  id text primary key, org_id text not null references organizations(id), branch_id text not null, name text not null,
  modalities text[] not null, status text not null default 'IN_SERVICE', maintenance jsonb not null default '[]',
  required_qualification text, turnaround_minutes int not null default 10
);
create table equipment_slots (
  id text primary key, org_id text not null references organizations(id), equipment_id text not null references equipment(id),
  booking_id text not null unique, during tstzrange not null, active boolean not null default true,
  exclude using gist (equipment_id with =, during with &&) where (active)
);
create table exams (
  id text primary key, org_id text not null references organizations(id), branch_id text not null, department_id text not null,
  booking_id text not null, patient_key text not null, referral_id text, referral_item_id text, modality text not null,
  accession text not null unique, equipment_id text, screening jsonb, identity_confirmed boolean not null default false,
  state text not null, state_version int not null, applied_keys jsonb not null default '[]', history jsonb not null default '[]',
  created_at timestamptz not null default now()
);
create table study_refs (
  org_id text not null references organizations(id), exam_id text not null, study_instance_uid text not null,
  accession text not null, instance_count int not null default 0, reconciliation text,
  primary key (org_id, study_instance_uid)
);
create table reports (
  id text primary key, org_id text not null references organizations(id), exam_id text not null unique, assignee text not null,
  current_version int not null default 1, created_at timestamptz not null default now()
);
create table report_versions (
  report_id text not null references reports(id), version_no int not null, org_id text not null references organizations(id),
  state text not null, data jsonb not null, primary key (report_id, version_no)
);
create table critical_findings (
  id text primary key, org_id text not null references organizations(id), report_id text not null, data jsonb not null,
  acknowledged boolean not null default false
);
create table payments (
  id text primary key, org_id text not null references organizations(id), booking_id text not null unique,
  state text not null, state_version int not null, applied_keys jsonb not null default '[]', history jsonb not null default '[]',
  amount_minor bigint not null, paid_minor bigint not null default 0, refunded_minor bigint not null default 0, charge_ref text
);
create table commands (
  org_id text not null, key text not null, result jsonb not null, primary key (org_id, key)
);
create table outbox (
  id bigserial primary key, org_id text not null, idempotency_key text not null unique, event jsonb not null,
  status text not null default 'PENDING' check (status in ('PENDING','SENT','DEAD')),
  attempts int not null default 0, next_attempt_at timestamptz not null default now(), last_error text
);
create table inbox (
  source text not null, idempotency_key text not null, received_at timestamptz not null default now(), primary key (source, idempotency_key)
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

-- Row level security: every tenant table is invisible without the tenant context (app.org_id).
do $$ declare t text; begin
  foreach t in array array['branches','departments','services','config_versions','patients','bookings','equipment','equipment_slots','exams','study_refs','reports','report_versions','critical_findings','payments','commands','outbox','audit_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
  end loop;
end $$;
alter table organizations enable row level security;
create policy tenant_isolation on organizations using (id = current_setting('app.org_id', true)) with check (id = current_setting('app.org_id', true));
alter table referrals enable row level security;
create policy tenant_isolation on referrals
  using (issuer_org_id = current_setting('app.org_id', true) or claimed_org_id = current_setting('app.org_id', true))
  with check (issuer_org_id = current_setting('app.org_id', true) or claimed_org_id = current_setting('app.org_id', true));
grant usage on schema public to rm_app;
grant select, insert, update on all tables in schema public to rm_app;
grant usage, select on all sequences in schema public to rm_app;
revoke update, delete on audit_log from rm_app;
