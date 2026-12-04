-- R02 structured reporting follow-ups and R12 screening programme tracking (4 Dec 2026, additive; wave 2 wc-radiology). A signed report with a coded
-- assessment creates a follow-up only when the centre has an approved rule for that category (no shipped clinical content). Ids, codes and dates only.
create table if not exists report_followups (
  org_id text not null, id text not null, report_id text not null, exam_id text not null, patient_key text not null,
  scheme text not null, category text not null, action text not null, interval_months int, modality text, due_on date,
  status text not null default 'OPEN' check (status in ('OPEN','BOOKED','DONE','DECLINED','NOT_NEEDED','LOST_TO_FOLLOW_UP')),
  rule_approved_by text not null, outcome_reason text, closed_by text, closed_at timestamptz,
  created_at timestamptz not null default now(), primary key (org_id, id), unique (org_id, report_id, scheme)
);
create index if not exists report_followups_due on report_followups (org_id, status, due_on);
alter table report_followups enable row level security;
create policy tenant_isolation on report_followups using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on report_followups to rm_app;
