-- E20 (4 Dec 2026, additive): the LOINC/RSNA Radiology Playbook from the Kiorex reference feed (contracts 1.70.0 kind RAD_LOINC_PLAYBOOK), synced like
-- Lab's LOINC list. One platform-wide list, the same for every centre (no tenant data). Empty until the founder records the dataset and both licences
-- (LOINC and RadLex, launch guide LG-REF-11): the screen then says "being licensed". Written only by the sync; centres read it.
create table if not exists reference_rad_procedures (
  item_key text primary key, version int not null, status text not null check (status in ('ACTIVE','WITHDRAWN')),
  loinc_num text not null, name_en text not null, name_ar text, rpid text, modality text, anatomic_region text, anatomic_focus text, laterality text,
  search_text text not null, payload jsonb not null, snapshot_seq bigint not null, source_name text not null, source_as_of date, licence_code text not null,
  synced_at timestamptz not null default now()
);
create index if not exists reference_rad_procedures_loinc on reference_rad_procedures (loinc_num);
create table if not exists reference_catalogue_state (
  kind text primary key, name text not null, name_ar text, licence_code text, attribution_text text not null default '', export_allowed boolean not null default false,
  snapshot_seq bigint not null default 0, as_of timestamptz, source_name text, source_version text, item_count int not null default 0,
  last_sync_at timestamptz, last_attempt_at timestamptz, last_status text, last_error text
);
grant select on reference_rad_procedures, reference_catalogue_state to rm_app;
