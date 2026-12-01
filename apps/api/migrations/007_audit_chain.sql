-- E48 Audit and Compliance: checkpoints that anchor the audit hash chain (additive). A checkpoint records the last audit entry id, its hash and the number of entries up to it,
-- so that a later rewrite, deletion or reordering of anything at or before it is detectable even when the chain is re-hashed consistently from the edit onwards.
create table audit_chain_checkpoints (
  id bigserial primary key, org_id text not null, -- no FK on purpose: audit_log has none either (an issuing clinic is audited under its own id)
 
  upto_id bigint not null, upto_hash text not null, entry_count bigint not null,
  sealed_by text not null, sealed_at timestamptz not null default now(),
  unique (org_id, upto_id)
);
create function audit_checkpoint_immutable() returns trigger language plpgsql as $$
begin raise exception 'audit_chain_checkpoints is append-only'; end $$;
create trigger audit_checkpoint_no_change before update or delete on audit_chain_checkpoints for each row execute function audit_checkpoint_immutable();
create trigger audit_checkpoint_no_truncate before truncate on audit_chain_checkpoints for each statement execute function audit_checkpoint_immutable();
alter table audit_chain_checkpoints enable row level security;
create policy tenant_isolation on audit_chain_checkpoints using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert on audit_chain_checkpoints to rm_app;
grant usage, select on all sequences in schema public to rm_app;
