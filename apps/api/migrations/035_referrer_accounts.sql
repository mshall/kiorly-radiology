-- S21 referrer accounts through Kiorex Passport (4 Dec 2026, additive): a referring doctor who opened a consent-gated referrer link signs in with Passport
-- (verified phone) and the account is bound to their referrer identity at this centre; afterwards they see every referral that names them and still has
-- an active, consented link. Staff can revoke an account.
create table if not exists referrer_accounts (
  org_id text not null, id text not null, passport_sub text not null, referrer_ref text not null, display_name text, phone text,
  created_at timestamptz not null, last_sign_in_at timestamptz, revoked_at timestamptz, revoked_by text, primary key (org_id, id), unique (org_id, passport_sub)
);
alter table referrer_accounts enable row level security;
drop policy if exists tenant_isolation on referrer_accounts;
create policy tenant_isolation on referrer_accounts using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on referrer_accounts to rm_app;
