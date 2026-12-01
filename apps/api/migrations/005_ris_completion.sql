-- Kiorly Radiology: RIS completion (additive, expand-only). Templates, peer review, report verification, sharing, billing, notifications, MPPS, DICOM station identity.
alter table equipment add column if not exists ae_title text;
alter table organizations add column if not exists timezone text not null default 'Africa/Cairo';
alter table organizations add column if not exists invoice_seq bigint not null default 0;

create table report_templates (
  id text primary key, org_id text not null references organizations(id),
  modality text not null, name_en text not null, name_ar text not null default '', language text not null check (language in ('en','ar')),
  technique text not null default '', findings text not null default '', impression text not null default '',
  version int not null default 1, active boolean not null default true, created_by text not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index on report_templates (org_id, modality, active);

create table report_peer_reviews (
  id text primary key, org_id text not null references organizations(id), report_id text not null, version_no int not null,
  reviewer text not null, decision text not null check (decision in ('APPROVED','RETURNED')), comment text not null default '',
  at timestamptz not null default now()
);
create index on report_peer_reviews (org_id, report_id, version_no);

-- Public verification codes for sealed reports. Looked up without a tenant context through the system role; the answer carries no clinical or patient data.
create table report_verifications (
  code text primary key, org_id text not null references organizations(id), report_id text not null, version_no int not null,
  content_hash text not null, signed_at timestamptz not null, unique (report_id, version_no)
);

create table report_shares (
  id text primary key, org_id text not null references organizations(id), report_id text not null, version_no int not null,
  audience text not null check (audience in ('PATIENT','REFERRER','THIRD_PARTY')), token_hash text not null unique,
  consent_basis text not null, consent_by text not null, expires_at timestamptz not null, revoked_at timestamptz,
  created_by text not null, created_at timestamptz not null default now(), access_count int not null default 0, last_access_at timestamptz
);
create index on report_shares (org_id, report_id);

create table charge_items (
  id text primary key, org_id text not null references organizations(id), exam_id text not null unique, booking_id text not null,
  service_id text not null, code text not null, description text not null, amount_minor bigint not null check (amount_minor >= 0),
  payer text not null default 'SELF' check (payer in ('SELF','INSURANCE')), status text not null default 'CAPTURED' check (status in ('CAPTURED','INVOICED','VOIDED')),
  invoice_id text, void_reason text, created_at timestamptz not null default now()
);
create index on charge_items (org_id, status);
create table invoices (
  id text primary key, org_id text not null references organizations(id), number text not null, booking_id text not null unique,
  patient_key text not null, total_minor bigint not null, status text not null default 'ISSUED' check (status in ('ISSUED','VOIDED')), issued_by text not null,
  issued_at timestamptz not null default now(), unique (org_id, number)
);

create table notifications_log (
  id bigserial primary key, org_id text not null references organizations(id), idempotency_key text not null unique,
  recipient text not null, template text not null, channel text not null, data jsonb not null default '{}',
  status text not null default 'PENDING' check (status in ('PENDING','SENT','DEAD')), attempts int not null default 0,
  next_attempt_at timestamptz not null default now(), last_error text, created_at timestamptz not null default now()
);
create index on notifications_log (status, next_attempt_at);

create table mpps_messages (
  org_id text not null references organizations(id), sop_instance_uid text not null, status text not null, accession text not null,
  outcome text not null, at timestamptz not null default now(), primary key (org_id, sop_instance_uid, status)
);

do $$ declare t text; begin
  foreach t in array array['report_templates','report_peer_reviews','report_verifications','report_shares','charge_items','invoices','notifications_log','mpps_messages'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
  end loop;
end $$;
grant select, insert, update on all tables in schema public to rm_app;
grant usage, select on all sequences in schema public to rm_app;
revoke update, delete on audit_log from rm_app;
