-- S12 staff credential register (4 Dec 2026, additive; wave 2 wc-radiology). Modelled on Kiorly Clinic PRVER: a credential is entered, a DIFFERENT person
-- verifies it against the issuer, and it lapses on its expiry date whatever the stored status says (@kiorex/engines credentialExpiry). Report signing and
-- screening-rule approval are decided from this register, never from a token claim (ADR-029 / KA-13: Passport carries no licence). No patient data.
create table if not exists staff_credentials (
  org_id text not null, id text not null, staff_ref text not null,
  kind text not null check (kind in ('PROFESSIONAL_LICENCE','SYNDICATE_REGISTRATION','SPECIALTY_CERTIFICATE','RADIATION_SAFETY','CPR_BLS','OTHER')),
  issuer text not null, number text not null, scope text, issued_on date, expires_on date,
  status text not null default 'UNVERIFIED' check (status in ('UNVERIFIED','VERIFIED','EXPIRED','SUSPENDED','REVOKED')),
  verified_by text, verified_at timestamptz, document_ref text, status_reason text,
  created_by text not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  primary key (org_id, id)
);
create index if not exists staff_credentials_staff on staff_credentials (org_id, staff_ref);
alter table staff_credentials enable row level security;
create policy tenant_isolation on staff_credentials using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on staff_credentials to rm_app;

-- Expiry alerts raised once per credential, expiry date and threshold (dedupe key from the engine).
create table if not exists credential_alerts_sent (
  org_id text not null, dedupe_key text not null, credential_id text not null, level text not null, sent_at timestamptz not null default now(),
  primary key (org_id, dedupe_key)
);
alter table credential_alerts_sent enable row level security;
create policy tenant_isolation on credential_alerts_sent using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert on credential_alerts_sent to rm_app;
