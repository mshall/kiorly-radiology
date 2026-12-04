-- Staff sign-in through Kiorex Passport (4 Dec 2026, additive). A practice admin invites a person by phone and role; the first Passport sign-in with that
-- VERIFIED phone binds the Passport subject; afterwards the subject alone signs in. Passport proves identity, this table grants access. No clinical data.
create table if not exists staff_links (
  org_id text not null, id text not null, role text not null, phone text, display_name text, passport_sub text,
  status text not null check (status in ('INVITED','ACTIVE','REVOKED')), invited_by text not null,
  created_at timestamptz not null default now(), linked_at timestamptz, revoked_at timestamptz, last_sign_in_at timestamptz,
  primary key (org_id, id)
);
create unique index if not exists staff_links_sub on staff_links (org_id, passport_sub) where passport_sub is not null and status <> 'REVOKED';
create unique index if not exists staff_links_phone on staff_links (org_id, phone) where phone is not null and status = 'INVITED';
create index if not exists staff_links_lookup on staff_links (passport_sub) where status = 'ACTIVE';
alter table staff_links enable row level security;
create policy tenant_isolation on staff_links using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on staff_links to kd_app;
