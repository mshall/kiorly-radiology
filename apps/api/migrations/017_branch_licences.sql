-- contracts 1.39.0 (additive): facility licence evidence a centre records per branch, shown to Kiorex on the partner Facility for ops approval.
-- Recorded by the centre's administrator; Kiorly does not verify it with a regulator. Existing branches are unchanged (NULL = not recorded).
alter table branches add column if not exists licence_no text;
alter table branches add column if not exists licence_valid_until date;
alter table branches add column if not exists radiation_licence_no text;
alter table branches add column if not exists radiation_licence_valid_until date;
