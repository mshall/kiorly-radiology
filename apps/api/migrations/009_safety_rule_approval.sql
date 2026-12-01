-- E22 Clinical Safety: screening rules as versioned, maker-checker approved records (additive; dormant until the flag radiology.safety.rule_approval is switched on).
-- Today screening_rules is ordinary configuration whose reviewer field is typed by whoever saves it; with the flag on, only versions approved here fire.
create table screening_rule_versions (
  org_id text not null, rule_id text not null, version int not null,
  rule jsonb not null,                                   -- modalities, questionKey, triggerAnswer, severity (no reviewer: the reviewer is the approver below)
  state text not null check (state in ('DRAFT','APPROVED','RETIRED','REJECTED')),
  author text not null, authored_at timestamptz not null default now(),
  approver text, approver_role text, decided_at timestamptz, note text,
  primary key (org_id, rule_id, version),
  check (approver is null or approver <> author),        -- maker-checker, enforced by the database as well as by the code
  check (state not in ('APPROVED','REJECTED') or (approver is not null and approver_role is not null and decided_at is not null))
);
alter table screening_rule_versions enable row level security;
create policy tenant_isolation on screening_rule_versions using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on screening_rule_versions to rm_app;
