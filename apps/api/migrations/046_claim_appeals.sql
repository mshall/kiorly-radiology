-- Appeals against a payer's answer. One open appeal per claim. Additive.
create table claim_appeals (
  org_id text not null references organizations(id), id text not null, claim_id text not null, reason text not null,
  filed_by text not null, filed_at timestamptz not null default now(),
  outcome text check (outcome in ('UPHELD', 'OVERTURNED', 'WITHDRAWN')), outcome_note text, decided_by text, decided_at timestamptz,
  primary key (org_id, id)
);
create unique index claim_appeals_one_open on claim_appeals (org_id, claim_id) where outcome is null;
alter table claim_appeals enable row level security;
create policy tenant_isolation on claim_appeals using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on claim_appeals to rm_app;
