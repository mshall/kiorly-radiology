-- S01 online self-booking: a short hold on a slot while the patient finishes booking (4 Dec 2026, additive; wave 2 wc-radiology; contracts 1.56.0
-- VerticalBookingHeld / VerticalBookingHoldResolved). The hold occupies the machine through an equipment_slots row (booking_id 'hold:<id>'), so the existing
-- exclusion constraint keeps holds and bookings from ever overlapping. A deposit is recorded as an amount due, never charged here. Ids and times only.
create table if not exists booking_holds (
  org_id text not null, id text not null, service_id text not null, equipment_id text not null, branch_id text not null,
  starts_at timestamptz not null, ends_at timestamptz not null, hold_expires_at timestamptz not null,
  channel text not null check (channel in ('KIOREX_APP','WEB_WIDGET','STAFF')), patient_key text, source_ref text,
  deposit_required_minor bigint, currency text,
  state text not null default 'HELD' check (state in ('HELD','CONFIRMED','EXPIRED','RELEASED')), booking_id text, resolved_at timestamptz,
  created_by text not null, created_at timestamptz not null default now(), primary key (org_id, id)
);
create index if not exists booking_holds_open on booking_holds (org_id, state, hold_expires_at);
alter table booking_holds enable row level security;
create policy tenant_isolation on booking_holds using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
grant select, insert, update on booking_holds to rm_app;
