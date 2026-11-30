-- Patient identity (@kiorex/patient-identity 0.1.0): additive, expand-only.
-- 1. Optional sex and Egyptian National ID blind index (HMAC, never the number) on the radiology-local registry.
alter table patients add column sex text check (sex in ('M','F'));
alter table patients add column national_id_hash text;
alter table patients add column national_id_last4 text;
-- 2. Indexes for the match endpoint (all organisation scoped): phone, national id, case-insensitive name prefix.
create index patients_org_phone_idx on patients (org_id, phone_hash);
create index patients_org_nid_idx on patients (org_id, national_id_hash) where national_id_hash is not null;
create index patients_org_name_idx on patients (org_id, lower(full_name) text_pattern_ops);

-- 3. A study can never be associated with a different patient.
-- An exam's patient_key must equal its booking's patient_key (same organisation), on insert and on any change.
create function exams_patient_matches_booking() returns trigger language plpgsql as $$
declare bp text;
begin
  select patient_key into bp from bookings where id = new.booking_id and org_id = new.org_id;
  if bp is null or bp <> new.patient_key then
    raise exception 'exam patient_key must equal the booking patient_key' using errcode = 'RM001';
  end if;
  return new;
end $$;
create trigger exams_patient_guard before insert or update of patient_key, booking_id, org_id on exams
  for each row execute function exams_patient_matches_booking();

-- A booking's patient cannot be changed once an exam exists for it.
create function bookings_patient_frozen_after_exam() returns trigger language plpgsql as $$
begin
  if new.patient_key is distinct from old.patient_key and exists (select 1 from exams where booking_id = old.id) then
    raise exception 'booking patient_key cannot change after an exam exists' using errcode = 'RM001';
  end if;
  return new;
end $$;
create trigger bookings_patient_guard before update of patient_key on bookings
  for each row execute function bookings_patient_frozen_after_exam();

-- A study reference belongs to exactly one exam, carries that exam's accession, and is never re-pointed.
create function study_refs_consistent() returns trigger language plpgsql as $$
declare acc text;
begin
  if tg_op = 'UPDATE' and (new.exam_id <> old.exam_id or new.study_instance_uid <> old.study_instance_uid or new.accession <> old.accession or new.org_id <> old.org_id) then
    raise exception 'a study reference cannot be moved to another exam or accession' using errcode = 'RM002';
  end if;
  select accession into acc from exams where id = new.exam_id and org_id = new.org_id;
  if acc is null or acc <> new.accession then
    raise exception 'study accession must equal the exam accession' using errcode = 'RM002';
  end if;
  return new;
end $$;
create trigger study_refs_guard before insert or update on study_refs
  for each row execute function study_refs_consistent();
