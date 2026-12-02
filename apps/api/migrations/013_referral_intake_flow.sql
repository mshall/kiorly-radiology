-- E18 referral consumer in the flow and E10/consent revocation (additive, backward compatible). The intake status check is widened (a superset); no row changes.
alter table referral_intake drop constraint if exists referral_intake_status_check;
alter table referral_intake add constraint referral_intake_status_check check (status in ('RECEIVED','CANCELLED','SUPERSEDED','CONSENT_REVOKED'));

-- Which announced referral version a local referral was accepted from. A later cancellation, supersession or consent revocation of that version
-- stops new bookings and examination start for the local referral; nothing already performed changes.
create table referral_intake_links (
  org_id text not null, source text not null, referral_id text not null, version int not null,
  local_referral_id text not null, accepted_by text not null, accepted_at timestamptz not null default now(),
  primary key (org_id, local_referral_id),
  unique (org_id, source, referral_id, version)
);
alter table referral_intake_links enable row level security;
create policy tenant_isolation on referral_intake_links using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert on referral_intake_links to rm_app;
