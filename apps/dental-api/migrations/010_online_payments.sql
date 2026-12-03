-- WS5 Kiorly Pay (additive): the product side of online payments. An intent this product created (one row each), refunds requested here or reported by the
-- gateway, and every signed callback event received (applied at most once). Money columns are integer minor units; no card, patient or clinical value.
create table if not exists online_payments (
  org_id text not null, intent_id text not null, subject_type text not null, subject_id text not null, purpose text not null,
  model text not null check (model in ('STANDALONE','MARKETPLACE')), merchant_id text not null,
  amount_minor bigint not null check (amount_minor > 0), currency text not null, status text not null,
  captured_minor bigint not null default 0, refunded_minor bigint not null default 0, last_sequence int not null default 0,
  checkout_url text, created_by text not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  primary key (org_id, intent_id)
);
create index if not exists online_payments_subject on online_payments (org_id, subject_type, subject_id);
create table if not exists online_refunds (
  org_id text not null, refund_id text not null, intent_id text not null, amount_minor bigint not null check (amount_minor > 0), status text not null,
  reason text, last_sequence int not null default 0, created_at timestamptz not null default now(), primary key (org_id, refund_id)
);
create table if not exists pay_callback_events (
  event_id text primary key, org_id text not null, type text not null, intent_id text not null, received_at timestamptz not null default now()
);
alter table online_payments enable row level security;
alter table online_refunds enable row level security;
alter table pay_callback_events enable row level security;
create policy tenant_isolation on online_payments using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
create policy tenant_isolation on online_refunds using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
create policy tenant_isolation on pay_callback_events using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on online_payments, online_refunds to kd_app;
grant select, insert on pay_callback_events to kd_app;
