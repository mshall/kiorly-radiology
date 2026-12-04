-- S19 data-protection operations (4 Dec 2026, additive; wave 2 wc-radiology) on @kiorex/engines dataProtection: data-subject requests (access, portability,
-- correction, erasure, objection) with deadlines and one extension, legal holds that always win, and retention decided only by counsel-approved periods.
create table if not exists data_requests (
  org_id text not null, id text not null, patient_key text not null, kind text not null, state text not null, received_at timestamptz not null, due_on date not null,
  extended boolean not null default false, identity_method text, outcome jsonb, history jsonb not null, policy_source text not null, primary key (org_id, id)
);
create index if not exists data_requests_open on data_requests (org_id, state, due_on);
alter table data_requests enable row level security;
create policy tenant_isolation on data_requests using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on data_requests to rm_app;
create table if not exists legal_holds (
  org_id text not null, id text not null, patient_key text, record_type text, reason text not null, placed_by text not null, placed_at timestamptz not null,
  released_at timestamptz, released_by text, primary key (org_id, id)
);
alter table legal_holds enable row level security;
create policy tenant_isolation on legal_holds using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on legal_holds to rm_app;
