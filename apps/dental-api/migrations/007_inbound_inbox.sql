-- E46 inbound side for Kiorly Dental (additive). Same table contract as Radiology (vertical-framework SqlInboxStore); dormant until the organisation's
-- launch-locked dental.marketplace flag is on (inbound events only come from the Kiorex platform).
create table inbound_events (
  id bigserial primary key, org_id text not null,
  source text not null, event_id text not null, event_type text not null,
  state text not null check (state in ('PROCESSED','FAILED','DEAD','IGNORED')),
  attempts int not null default 0, next_attempt_at timestamptz not null default now(), last_error text,
  payload jsonb not null,
  received_at timestamptz not null default now(), processed_at timestamptz,
  unique (org_id, source, event_id)
);
create index inbound_events_due on inbound_events (state, next_attempt_at) where state = 'FAILED';
alter table inbound_events enable row level security;
create policy tenant_isolation on inbound_events using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on inbound_events to kd_app;
grant usage, select on all sequences in schema public to kd_app;
