-- Real image storage (ADR-105): one row per viewing session (a short-lived image token's first use), so every view of a study is audited exactly once
-- without an audit row per image frame. Hashes only: no Study Instance UID, accession or token in clear.
create table if not exists image_views (
  org_id text not null,
  token_hash text not null,
  user_id text not null,
  study_hash text not null,
  first_at timestamptz not null default now(),
  primary key (org_id, token_hash)
);
alter table image_views enable row level security;
create policy tenant_isolation on image_views using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert on image_views to rm_app;
