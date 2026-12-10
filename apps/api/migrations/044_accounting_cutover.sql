-- ADR-113: the accrual view is off until an organisation has a cut-over date (the first day of a month, chosen later). Additive.
create table accounting_cutover (
  org_id text primary key references organizations(id), starts_on date not null check (extract(day from starts_on) = 1),
  set_by text not null, set_at timestamptz not null default now()
);
-- from the cut-over, a refund is asked for by one person and approved by another
create table refund_request (
  org_id text not null references organizations(id), id text not null, booking_id text not null, amount_minor bigint not null check (amount_minor > 0), reason text not null,
  requested_by text not null, approved_by text, used_key text, created_at timestamptz not null default now(), approved_at timestamptz,
  primary key (org_id, id),
  constraint refund_request_two_people check (approved_by is null or approved_by <> requested_by)
);
alter table accounting_cutover enable row level security;
create policy tenant_isolation on accounting_cutover using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
alter table refund_request enable row level security;
create policy tenant_isolation on refund_request using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select on accounting_cutover to rm_app;
grant select, insert, update on refund_request to rm_app;
