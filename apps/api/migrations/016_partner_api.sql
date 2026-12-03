-- G-XP-01 (additive): a booking made by Kiorex through the partner API keeps the Kiorex booking id, so a repeated request is a replay and status and cancel
-- are addressed by it. Existing bookings are unchanged (NULL).
alter table bookings add column kiorex_source_ref text;
create unique index bookings_kiorex_source_ref on bookings (org_id, kiorex_source_ref) where kiorex_source_ref is not null;
