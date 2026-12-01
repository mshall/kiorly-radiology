-- Provider wiring (E45 PACS query, E47 upload scanning, E34 insurance, E38 push) on the shared provider layer (@kiorex/engines `providers`). Additive; every family is OFF until the organisation's
-- launch-locked flag is switched on, and every adapter is FIXTURE_TESTED only (no real provider was contacted).
create table provider_audit (
  id bigserial primary key, org_id text not null, direction text not null, family text not null, adapter_id text not null, mode text not null, provenance text not null,
  operation text not null, outcome text not null, error_code text, http_status int, attempts int, duration_ms int, idempotency_key text, correlation_id text, vendor_ref text,
  at timestamptz not null default now()
);
create index provider_audit_org on provider_audit (org_id, at desc);
create table provider_idempotency (
  org_id text not null, family text not null, adapter_id text not null, key_hash text not null, state text not null, vendor_ref text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  primary key (org_id, family, adapter_id, key_hash)
);
-- the organisation's choice per family: mode and adapter, settings hold only plain values and secret references ("env:NAME")
create table provider_settings (
  org_id text not null, family text not null, mode text not null check (mode in ('simulated','sandbox','live')), adapter text not null default '',
  settings jsonb not null default '{}', updated_by text not null, updated_at timestamptz not null default now(),
  primary key (org_id, family)
);
create table insurance_requests (
  id text primary key, org_id text not null, subject_id text not null,              -- booking id (Radiology) or claim id (Dental)
  kind text not null check (kind in ('ELIGIBILITY','CLAIM')), payer_ref text not null, member_ref_hash text not null,
  status text not null, payer_claim_ref text, approved_minor bigint, provenance text not null, adapter_id text not null,
  applied boolean not null default false,                                           -- true only when the answer came from a sandbox or live adapter and was applied to the record
  created_by text not null, created_at timestamptz not null default now()
);
create index insurance_requests_subject on insurance_requests (org_id, subject_id);
create table upload_scans (
  id bigserial primary key, org_id text not null, subject_id text not null, sha256 text not null, size_bytes bigint not null, verdict text not null,
  provenance text, adapter_id text, accepted boolean not null, reason text, at timestamptz not null default now()
);
create table push_devices (
  id text primary key, org_id text not null, user_id text not null, platform text not null check (platform in ('fcm','expo','apns')), token text not null,
  created_at timestamptz not null default now(), revoked_at timestamptz, unique (org_id, token)
);
do $$ declare t text; begin
  foreach t in array array['provider_audit','provider_idempotency','provider_settings','insurance_requests','upload_scans','push_devices'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
  end loop;
end $$;
grant select, insert, update on provider_audit, provider_idempotency, provider_settings, insurance_requests, upload_scans, push_devices to rm_app;
grant usage, select on all sequences in schema public to rm_app;
revoke update, delete on provider_audit from rm_app;
