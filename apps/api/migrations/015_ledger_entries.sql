-- E31 Financial Ledger for Gate D (additive): one balanced posting per money movement, written in the transaction of the business change.
-- Append-only: UPDATE, DELETE and TRUNCATE are refused by the database; a correction is a mirror posting. Existing tables are unchanged.
create table ledger_entries (
  id bigserial primary key, org_id text not null, posting_key text not null, kind text not null,
  debit_account text not null, credit_account text not null check (debit_account <> credit_account),
  amount_minor bigint not null check (amount_minor > 0), currency text not null check (currency ~ '^[A-Z]{3}$'),
  source_type text not null, source_id text not null, mirrors_key text, created_at timestamptz not null default now(),
  unique (org_id, posting_key)
);
create index ledger_entries_source on ledger_entries (org_id, source_type, source_id);
create function ledger_entries_append_only() returns trigger language plpgsql as $$ begin raise exception 'ledger_entries is append-only: post a mirror entry instead'; end $$;
create trigger ledger_entries_no_change before update or delete on ledger_entries for each row execute function ledger_entries_append_only();
create trigger ledger_entries_no_truncate before truncate on ledger_entries for each statement execute function ledger_entries_append_only();
alter table ledger_entries enable row level security;
create policy tenant_isolation on ledger_entries using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert on ledger_entries to rm_app;
grant usage, select on all sequences in schema public to rm_app;
