-- S21 referrer portal (4 Dec 2026, additive; wave 2 wc-radiology) on KVF `referrals`: a link per referral for the referring doctor, issued only with the
-- patient's recorded consent, 1 to 90 days, revocable; only the SHA-256 of its secret is stored.
create table if not exists referrer_links (
  org_id text not null, link_id text not null, referral_id text not null, referrer_ref text not null, secret_sha256 text not null,
  expires_at timestamptz not null, revoked_at timestamptz, consent_ref text not null, created_by text not null, created_at timestamptz not null,
  open_count int not null default 0, last_open_at timestamptz, primary key (org_id, link_id)
);
alter table referrer_links enable row level security;
drop policy if exists tenant_isolation on referrer_links;
create policy tenant_isolation on referrer_links using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on referrer_links to rm_app;
