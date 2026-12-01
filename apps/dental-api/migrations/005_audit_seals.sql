-- E48 on the shared engine (@kiorex/engines auditChain): seals record a hash over a segment of audit rows, chained to the previous seal. Additive.
-- The table audit_chain_checkpoints from migration 003 (a product-local design, never used by a released build) is superseded by this one and is no longer read or written.
create table audit_chain_seals (
  org_id text not null, seq int not null,
  up_to_at timestamptz not null, up_to_id text not null, row_count bigint not null,
  chain_hash text not null, prev_chain_hash text not null,
  sealed_by text not null, sealed_at timestamptz not null default now(),
  primary key (org_id, seq)
);
create function audit_seal_immutable() returns trigger language plpgsql as $$
begin raise exception 'audit_chain_seals is append-only'; end $$;
create trigger audit_seal_no_change before update or delete on audit_chain_seals for each row execute function audit_seal_immutable();
create trigger audit_seal_no_truncate before truncate on audit_chain_seals for each statement execute function audit_seal_immutable();
alter table audit_chain_seals enable row level security;
create policy tenant_isolation on audit_chain_seals using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert on audit_chain_seals to kd_app;
