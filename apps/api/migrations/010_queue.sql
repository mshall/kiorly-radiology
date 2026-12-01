-- E14 Queue Management: a waiting-room queue per branch (additive; dormant until the organisation switches the launch-locked flag radiology.queue on).
create table queue_tickets (
  org_id text not null, id text not null, branch_id text not null,
  day date not null, seq int not null,                              -- display number, restarts every local day per branch
  booking_id text, patient_key text not null, modality text,
  priority text not null check (priority in ('STAT','URGENT','ROUTINE')),
  state text not null check (state in ('WAITING','CALLED','IN_PROGRESS','DONE','NO_SHOW','CANCELLED')),
  station text, joined_at timestamptz not null, called_at timestamptz, started_at timestamptz, finished_at timestamptz,
  version int not null default 1, created_by text not null,
  primary key (org_id, id), unique (org_id, branch_id, day, seq)
);
create unique index queue_one_open_per_booking on queue_tickets (org_id, booking_id) where booking_id is not null and state in ('WAITING','CALLED','IN_PROGRESS');
create index queue_waiting on queue_tickets (org_id, branch_id, state, joined_at);
create table queue_counters (org_id text not null, branch_id text not null, day date not null, value int not null default 0, primary key (org_id, branch_id, day));
do $$ declare t text; begin
  foreach t in array array['queue_tickets','queue_counters'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
  end loop;
end $$;
grant select, insert, update on queue_tickets, queue_counters to rm_app;
