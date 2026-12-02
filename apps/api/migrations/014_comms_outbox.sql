-- ADR-101 single communication layer, product side (additive). Table from @kiorex/engines 0.9.0 COMMS_OUTBOX_DDL; dormant until radiology.comms_via_hub (launch-locked) is on.

create table if not exists comms_outbox (
  id text primary key, org_id text not null, idempotency_key text not null, purpose text not null, request jsonb not null,
  state text not null default 'PENDING' check (state in ('PENDING','SENT','FAILED','EXPIRED')), attempts int not null default 0,
  next_attempt_at timestamptz not null default now(), expires_at timestamptz not null, lease_until timestamptz not null default 'epoch',
  communication_id text, accept_status text, last_error text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (org_id, idempotency_key));
create index if not exists comms_outbox_due on comms_outbox (next_attempt_at) where state = 'PENDING';
-- contact data lives in request.recipient: purge request->'recipient' and request->'variables' when a row is final + 7 days (retention job).
-- status callbacks from the hub (CommunicationDelivered / Read / Failed) land here; a request may be final at the hub after the product marked it SENT (accepted)
alter table comms_outbox add column if not exists final_status text;
alter table comms_outbox add column if not exists final_at timestamptz;
create index if not exists comms_outbox_key on comms_outbox (idempotency_key);
alter table comms_outbox enable row level security;
create policy tenant_isolation on comms_outbox using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on comms_outbox to rm_app;
