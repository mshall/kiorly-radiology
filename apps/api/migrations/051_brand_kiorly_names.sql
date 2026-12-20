-- Founder rule 20 Dec 2026: every legacy-brand name becomes Kiorly. ADDITIVE and idempotent: new columns are added beside the old ones
-- (the old columns stay, unused, no data loss, no table lock on a rename), stored values are copied/rewritten, check constraints are widened.
alter table organizations add column if not exists kiorly text not null default 'DISCONNECTED';
update organizations set kiorly = kiorex where kiorex is distinct from kiorly and kiorex = 'CONNECTED';
alter table organizations drop constraint if exists organizations_kiorly_check;
alter table organizations add constraint organizations_kiorly_check check (kiorly in ('CONNECTED','DISCONNECTED'));

alter table patients add column if not exists kiorly_passport_ref text;
update patients set kiorly_passport_ref = kiorex_passport_ref where kiorex_passport_ref is not null and kiorly_passport_ref is null;
create unique index if not exists patients_org_kiorly_passport_ref_idx on patients (org_id, kiorly_passport_ref) where kiorly_passport_ref is not null;

alter table bookings add column if not exists kiorly_source_ref text;
update bookings set kiorly_source_ref = kiorex_source_ref where kiorex_source_ref is not null and kiorly_source_ref is null;
create unique index if not exists bookings_kiorly_source_ref on bookings (org_id, kiorly_source_ref) where kiorly_source_ref is not null;

do $$
declare c record;
begin
  for c in select conname from pg_constraint where conrelid = 'bookings'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%KIOREX%' loop
    execute format('alter table bookings drop constraint %I', c.conname);
  end loop;
end $$;
update bookings set channel = 'KIORLY' where channel = 'KIOREX';
alter table bookings drop constraint if exists bookings_channel_kiorly_check;
alter table bookings add constraint bookings_channel_kiorly_check check (channel in ('DIRECT','KIORLY'));
-- booking_holds.channel keeps 'KIOREX_APP': the hold channel is validated by the pinned @kiorly/contracts VerticalBookingHeld schema; renamed with contracts 2.0.0.

-- stored per-organisation config key and referral source labels
insert into config_versions (org_id, key, version, value, created_by, reason, created_at)
  select org_id, 'kiorly_connect', version, value, created_by, reason, created_at from config_versions where key = 'kiorex_connect'
  on conflict (org_id, key, version) do nothing;
update inbound_events set source = 'kiorly-comms' where source = 'kiorex-comms';
update referrals set record = jsonb_set(record, '{document,source}', '"KIORLY_CLINIC"') where record #>> '{document,source}' = 'KIOREX_CLINIC';
update referrals set record = jsonb_set(record, '{document,source}', '"KIORLY_DIGITAL"') where record #>> '{document,source}' = 'KIOREX_DIGITAL';
