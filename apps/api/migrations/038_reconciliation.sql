-- E32 reconciliation and settlement (4 Dec 2026, additive) on @kiorex/engines reconcile: payout and bank statement lines imported by finance, matched once
-- against the ledger's online-payment postings (captures and refunds through Kiorly Pay), and a period settlement prepared, approved by a second person and
-- released only with no open exceptions. Kiorly never holds funds; this only records what the statements say.
create table if not exists statement_lines (
  org_id text not null, id text not null, source text not null check (source in ('KIORLY_PAY_PAYOUT','BANK')), external_id text not null,
  amount_minor bigint not null check (amount_minor <> 0), currency text not null check (currency ~ '^[A-Z]{3}$'), reference text not null, value_date date not null,
  imported_by text not null, imported_at timestamptz not null, primary key (org_id, id), unique (org_id, source, external_id)
);
create table if not exists recon_matches (
  org_id text not null, posting_key text not null, line_id text not null, kind text not null check (kind in ('EXACT','REFERENCE','AMOUNT_DATE')),
  run_id text not null, matched_at timestamptz not null, primary key (org_id, posting_key), unique (org_id, line_id)
);
create table if not exists recon_settlements (
  org_id text not null, id text not null, period_from date not null, period_to date not null, amount_minor bigint not null, currency text not null,
  state text not null check (state in ('PREPARED','APPROVED','RELEASED')), prepared_by text not null, approved_by text, released_by text, released_at timestamptz,
  created_at timestamptz not null, primary key (org_id, id)
);
create unique index if not exists recon_settlements_one_open on recon_settlements (org_id, period_from, period_to) where state <> 'RELEASED';
do $$ declare t text; begin
  foreach t in array array['statement_lines','recon_matches','recon_settlements'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
    execute format('grant select, insert, update on %I to rm_app', t);
  end loop;
end $$;
