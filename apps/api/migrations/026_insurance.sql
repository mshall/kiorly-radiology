-- S06 insurance (4 Dec 2026, additive; wave 2 wc-radiology) on @kiorex/engines insuranceCore (contracts 1.56.0 insurance types, InsuranceClaimStateChanged).
-- Payers are MANUAL or MOCK only (a REAL payer is refused until sandbox evidence exists). Ids, amounts and states; the payer's member reference is the only
-- identifier and stays here.
create table if not exists insurance_payers (
  org_id text not null, payer_ref text not null, name text not null, mode text not null check (mode in ('MANUAL','MOCK')), currency text not null,
  plans jsonb not null default '[]', active boolean not null default true, primary key (org_id, payer_ref)
);
create table if not exists insurance_price_lists (
  org_id text not null, payer_ref text not null, plan_ref text not null default '', currency text not null, entries jsonb not null, primary key (org_id, payer_ref, plan_ref)
);
create table if not exists insurance_eligibility (
  org_id text not null, id text not null, patient_key text not null, data jsonb not null, checked_at timestamptz not null, primary key (org_id, id)
);
create table if not exists insurance_preauths (
  org_id text not null, id text not null, patient_key text not null, status text not null, data jsonb not null, updated_at timestamptz not null, primary key (org_id, id)
);
create table if not exists insurance_claims (
  org_id text not null, id text not null, idempotency_key text not null, patient_key text not null, status text not null, data jsonb not null, updated_at timestamptz not null,
  primary key (org_id, id), unique (org_id, idempotency_key)
);
do $$ declare t text; begin
  foreach t in array array['insurance_payers','insurance_price_lists','insurance_eligibility','insurance_preauths','insurance_claims'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
    execute format('grant select, insert, update on %I to rm_app', t);
  end loop;
end $$;
