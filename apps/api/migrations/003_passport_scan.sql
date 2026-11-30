-- Provider-side Kiorex Passport scan: the per-provider pseudonym (kiorexPatientRef, kxpr_...) of a patient linked by a patient-approved scan.
-- Additive and nullable. Deliberately NOT patient_key: patient_key is referenced by bookings, exams and reports and is the external key hosts and Kiorex send, so a passport link must never rewrite it or collide with it.
alter table patients add column kiorex_passport_ref text;
create unique index patients_org_passport_ref_idx on patients (org_id, kiorex_passport_ref) where kiorex_passport_ref is not null;
