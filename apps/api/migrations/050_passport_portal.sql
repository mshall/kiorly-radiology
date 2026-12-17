-- PASSPORT_SCALE_01 ps-09 (section 08): the branded public portal profile of an imaging centre. Additive: one new table, nothing else is touched.
-- One profile per organisation; one owner per slug (global unique, lower-case). DRAFT by default: only PUBLISHED has a public projection.
-- Flag radiology.passport_portal_v1 (launch-locked, OFF) decides whether the public page answers at all.
create table passport_portal_profiles (
  org_id text primary key references organizations(id),
  slug text not null,
  status text not null default 'DRAFT' check (status in ('DRAFT', 'PUBLISHED', 'UNPUBLISHED')),
  display_name text not null,
  primary_color text not null default '#4338CA',
  logo_asset_path text,
  powered_by boolean not null default true,
  services jsonb not null default '[]',
  hours text,
  directions text,
  public_contact text,
  allowed_widget_origins text[] not null default '{}',
  return_hosts text[] not null default '{}',
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint passport_portal_slug_lower check (slug = lower(slug))
);
create unique index passport_portal_profiles_slug on passport_portal_profiles (slug);
alter table passport_portal_profiles enable row level security;
create policy tenant_isolation on passport_portal_profiles using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on passport_portal_profiles to rm_app;
