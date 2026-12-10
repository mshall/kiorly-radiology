-- A person's saved command center arrangement (V4.3 section 44). Additive.
create table command_center_layout (
  org_id text not null references organizations(id), user_id text not null, surface text not null, body jsonb not null, updated_at timestamptz not null default now(),
  primary key (org_id, user_id, surface)
);
alter table command_center_layout enable row level security;
create policy tenant_isolation on command_center_layout using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update, delete on command_center_layout to rm_app;
