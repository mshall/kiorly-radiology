-- E33 SaaS subscription on @kiorly/commerce-kernel (4 Dec 2026, additive): the SUB-01 tables the kernel's SubscriptionStore port writes through.
-- Plan activation, renewal, dunning and the downgrade to Lite live in the kernel; Radiology keeps only the store adapter and the authorisation.
-- Money is integer minor units. Plan prices are set by a Kiorly administrator; with no price row nothing is activated and nothing is charged (NEEDS_HUMAN).
-- Existing centres start on LITE: nothing in Radiology is gated on the edition yet, so this changes no behaviour.
alter table organizations add column if not exists edition text not null default 'LITE';
alter table organizations add column if not exists market_code text not null default 'EG';

create table if not exists org_subscriptions (
  org_id text primary key references organizations(id),
  status text not null check (status in ('ACTIVE','PAST_DUE','SUSPENDED')),
  billing_interval text not null check (billing_interval in ('MONTHLY','ANNUAL')),
  auto_renew boolean not null, auto_renew_forced text check (auto_renew_forced in ('ON','OFF')), auto_renew_changed_at timestamptz, auto_renew_changed_by text,
  current_period_start timestamptz not null, current_period_end timestamptz not null,
  -- a provider token reference and display details only; a card number is never accepted (the kernel refuses it)
  payment_token_ref text, payment_brand text, payment_last4 text check (payment_last4 is null or payment_last4 ~ '^[0-9]{4}$'), payment_exp_month int, payment_exp_year int,
  failed_attempts int not null default 0, first_failed_at timestamptz, next_retry_at timestamptz,
  previous_edition text, downgraded_to_lite_at timestamptz, downgrade_reason text, lite_read_only_grace_until timestamptz
);
create table if not exists subscription_invoices (
  org_id text not null, id text not null, number text not null, period_key text not null, period_start timestamptz not null, period_end timestamptz not null,
  edition text not null, currency text not null check (currency ~ '^[A-Z]{3}$'),
  subtotal_minor bigint not null check (subtotal_minor >= 0), tax_minor bigint not null check (tax_minor >= 0), total_minor bigint not null check (total_minor = subtotal_minor + tax_minor),
  status text not null check (status in ('ISSUED','PAID','VOID')), attempts int not null default 0, provider_ref text, issued_at timestamptz not null, paid_at timestamptz,
  primary key (id), unique (org_id, period_key)
);
create table if not exists subscription_events (
  id bigserial primary key, org_id text not null, type text not null, from_state jsonb, to_state jsonb not null, actor_id text, at timestamptz not null
);
create table if not exists subscription_notices (
  org_id text not null, dedupe_key text not null, kind text not null, payload jsonb not null, not_before timestamptz not null, created_at timestamptz not null,
  primary key (org_id, dedupe_key)
);
-- the platform's plan prices (not per organisation): one open row per edition, market and interval; a new price closes the open one
create table if not exists plan_prices (
  edition text not null, market_code text not null, billing_interval text not null check (billing_interval in ('MONTHLY','ANNUAL')),
  amount_minor bigint not null check (amount_minor > 0), currency text not null check (currency ~ '^[A-Z]{3}$'),
  valid_from timestamptz not null, valid_to timestamptz, created_by text not null, primary key (edition, market_code, billing_interval, valid_from)
);
create unique index if not exists plan_prices_one_open on plan_prices (edition, market_code, billing_interval) where valid_to is null;
-- signed renewal callbacks already applied (Kiorly Pay retries; a FAILED applied twice would advance dunning twice)
create table if not exists subscription_pay_events (event_id text primary key, org_id text not null, invoice_id text not null, received_at timestamptz not null);

do $$ declare t text; begin
  foreach t in array array['org_subscriptions','subscription_invoices','subscription_events','subscription_notices','subscription_pay_events'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
    execute format('grant select on %I to rm_app', t);
  end loop;
end $$;
grant select on plan_prices to rm_app;
