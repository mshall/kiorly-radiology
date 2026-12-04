-- S11 equipment register, preventive maintenance, calibration and downtime (4 Dec 2026, additive; wave 2 wc-radiology) on KVF `assets`. Planned downtime
-- occupies the machine's equipment_slots (booking_id 'downtime:<id>') so the exclusion constraint keeps bookings and holds off it.
create table if not exists equipment_assets (
  org_id text not null, equipment_id text not null, category text not null, serial_number text, schedules jsonb not null default '[]', retired_on date,
  updated_by text not null, updated_at timestamptz not null, primary key (org_id, equipment_id)
);
create table if not exists equipment_maintenance (
  org_id text not null, id text not null, equipment_id text not null, kind text not null check (kind in ('SERVICE','CALIBRATION','SAFETY_TEST','QA')),
  done_on date not null, note text, certificate_ref text, recorded_by text not null, recorded_at timestamptz not null, primary key (org_id, id)
);
create table if not exists equipment_downtime (
  org_id text not null, id text not null, equipment_id text not null, starts_at timestamptz not null, ends_at timestamptz, planned boolean not null,
  reason text not null, recorded_by text not null, closed_by text, primary key (org_id, id)
);
create unique index if not exists equipment_downtime_one_open on equipment_downtime (org_id, equipment_id) where ends_at is null and not planned;
do $$ declare t text; begin
  foreach t in array array['equipment_assets','equipment_maintenance','equipment_downtime'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
    execute format('grant select, insert, update on %I to rm_app', t);
  end loop;
end $$;
