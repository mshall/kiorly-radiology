-- PACS (DICOMweb) and Google Drive export integrations. Additive, expand-only. Every table is tenant-isolated by row level security.
-- Secrets are never stored in clear: `secret_blobs` holds AES-256-GCM ciphertext; configuration rows hold references only.

create table secret_blobs (
  org_id text not null references organizations(id), name text not null, blob bytea not null,
  updated_at timestamptz not null default now(), primary key (org_id, name)
);

create table pacs_connections (
  org_id text primary key references organizations(id),
  config jsonb not null,                       -- PacsConnectionConfig: URLs and secret REFERENCES only
  settings jsonb not null default '{}',        -- { autoAttachReports: boolean }
  enabled boolean not null default false,
  version int not null default 1,
  last_test jsonb,                             -- { at, ok, code, ms } never any archive content
  updated_by text not null, updated_at timestamptz not null default now()
);

create table pacs_attachments (
  id text primary key, org_id text not null references organizations(id),
  report_id text not null, version_no int not null, exam_id text not null,
  state text not null default 'PENDING' check (state in ('PENDING','DONE','FAILED','DEAD','CANCELLED')),
  attempts int not null default 0, next_attempt_at timestamptz not null default now(), last_error text,
  study_instance_uid text, sop_instance_uid text,
  created_by text not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (org_id, report_id, version_no)
);

create table drive_connections (
  org_id text primary key references organizations(id),
  state text not null check (state in ('CONNECTED','DISABLED','AUTH_LOST')),
  token_ref text, folder_id text, folder_name text, scope text not null,
  consent jsonb not null,                      -- { by, at, version }
  settings jsonb not null default '{}',        -- { autoExportReports, autoExportImages }
  connected_at timestamptz, disabled_at timestamptz, disabled_by text, disabled_reason text, last_error text,
  updated_at timestamptz not null default now()
);

create table drive_oauth_states (
  state_hash text primary key, org_id text not null references organizations(id), user_id text not null,
  consent jsonb not null, expires_at timestamptz not null, created_at timestamptz not null default now()
);

create table drive_exports (
  id text primary key, org_id text not null references organizations(id),
  kind text not null check (kind in ('REPORT','STUDY')), source_id text not null, version_no int not null default 0,
  state text not null default 'PENDING' check (state in ('PENDING','UPLOADING','FAILED','DONE','DEAD','CANCELLED')),
  attempts int not null default 0, next_attempt_at timestamptz not null default now(), lease_until timestamptz,
  file_name text, total_bytes bigint, content_sha256 text, session_uri text, uploaded_bytes bigint not null default 0,
  drive_file_id text, last_error text, created_by text not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (org_id, kind, source_id, version_no)
);
create index drive_exports_due on drive_exports (next_attempt_at) where state in ('PENDING','FAILED');

do $$ declare t text; begin
  foreach t in array array['secret_blobs','pacs_connections','pacs_attachments','drive_connections','drive_oauth_states','drive_exports'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
  end loop;
end $$;
grant select, insert, update, delete on secret_blobs, pacs_connections, pacs_attachments, drive_connections, drive_oauth_states, drive_exports to rm_app;
