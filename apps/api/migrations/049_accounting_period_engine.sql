-- D-FIN-PERIOD-CLOSE-1 U8 (Radiology): accounting period engine tables, SQL template (design section 9). Additive only.
-- SQL products use snake_case + org_id + row level security by org like ledger_entries. Every transition/posting takes the per-ledger advisory lock in the engine.
create table accounting_policy (
  id bigserial primary key, org_id text not null, ledger_id text not null, version int not null,
  materiality_minor_by_currency jsonb, exceptable_checks jsonb, reopen_max_hours int,
  require_second_approver_kinds jsonb, auto_soft_close boolean, schedule jsonb,
  country_policy_ref text, status text not null default 'DRAFT', created_at timestamptz not null default now(),
  unique (org_id, ledger_id, version)
);
create table fiscal_calendar (
  id bigserial primary key, org_id text not null, ledger_id text not null, version int not null,
  effective_from timestamptz not null, timezone text not null, year_start_month int not null, year_start_day int not null,
  pattern text not null, quarter_grouping text, status text not null default 'DRAFT', created_at timestamptz not null default now(),
  unique (org_id, ledger_id, version)
);
create table accounting_period (
  id bigserial primary key, org_id text not null, ledger_id text not null, branch_id text, kind text not null,
  calendar_version int not null, label text not null, local_start date not null, local_end date not null,
  starts_at timestamptz not null, ends_at timestamptz not null, parent_period_id bigint,
  state text not null, version int not null default 1, reopen_count int not null default 0, locked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (ledger_id, branch_id, kind, local_start)
);
create index accounting_period_org on accounting_period (org_id, ledger_id, state);
create table period_transition (
  id bigserial primary key, org_id text not null, period_id bigint not null, from_state text, to_state text not null,
  event text not null, actor text not null, actor_role text not null, reason text, idempotency_key text not null,
  version int not null, readiness_run_id bigint, approval_id text, request_id bigint,
  hash_prev text, hash text not null, at timestamptz not null default now(),
  unique (org_id, idempotency_key)
);
create function period_transition_append_only() returns trigger language plpgsql as $$ begin raise exception 'period_transition is append-only'; end $$;
create trigger period_transition_no_change before update or delete on period_transition for each row execute function period_transition_append_only();
create trigger period_transition_no_truncate before truncate on period_transition for each statement execute function period_transition_append_only();
create table period_close_run (
  id bigserial primary key, org_id text not null, period_id bigint not null, checks_json jsonb not null,
  totals_by_currency_json jsonb, input_fingerprint text not null, prepared_by text not null,
  prepared_at timestamptz not null default now()
);
create trigger period_close_run_no_change before update or delete on period_close_run for each row execute function period_transition_append_only();
create table period_exception (
  id bigserial primary key, org_id text not null, close_run_id bigint not null, check_id text not null,
  amounts_json jsonb, justification text not null, accepted_by text not null, expires_at timestamptz,
  created_at timestamptz not null default now()
);
create table period_reopen_request (
  id bigserial primary key, org_id text not null, period_id bigint not null, requested_by text not null,
  reason_code text not null, reason_text text, scope_json jsonb, window_start timestamptz, window_end timestamptz,
  status text not null, approved_by text, approved_at timestamptz, step_up_evidence text, reconcile_run_id bigint,
  reclosed_at timestamptz, created_at timestamptz not null default now()
);
create table period_adjustment_link (
  id bigserial primary key, org_id text not null, adjustment_id text not null, original_ref_type text not null,
  original_ref_id text not null, original_period_id bigint, posted_period_id bigint not null,
  created_at timestamptz not null default now()
);
create table period_closed_figures (
  id bigserial primary key, org_id text not null, period_id bigint not null, close_version int not null,
  fingerprint text not null, figures_json jsonb not null, created_at timestamptz not null default now()
);
create trigger period_closed_figures_no_change before update or delete on period_closed_figures for each row execute function period_transition_append_only();
create table country_accounting_policy (
  id bigserial primary key, country_code text not null, parameter text not null, value text,
  status text not null default 'UNVALIDATED', validated_by text, evidence_ref text, valid_from timestamptz,
  created_at timestamptz not null default now(),
  unique (country_code, parameter)
);
alter table accounting_policy enable row level security; create policy tenant_isolation on accounting_policy using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
alter table fiscal_calendar enable row level security; create policy tenant_isolation on fiscal_calendar using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
alter table accounting_period enable row level security; create policy tenant_isolation on accounting_period using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
alter table period_transition enable row level security; create policy tenant_isolation on period_transition using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
alter table period_close_run enable row level security; create policy tenant_isolation on period_close_run using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
alter table period_exception enable row level security; create policy tenant_isolation on period_exception using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
alter table period_reopen_request enable row level security; create policy tenant_isolation on period_reopen_request using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
alter table period_adjustment_link enable row level security; create policy tenant_isolation on period_adjustment_link using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
alter table period_closed_figures enable row level security; create policy tenant_isolation on period_closed_figures using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert on accounting_policy, fiscal_calendar, accounting_period, period_transition, period_close_run, period_exception, period_reopen_request, period_adjustment_link, period_closed_figures to rm_app;
grant usage, select on all sequences in schema public to rm_app;
