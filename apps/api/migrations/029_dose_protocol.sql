-- R03 radiation dose tracking and R04 protocolling (4 Dec 2026, additive; wave 2 wc-radiology). Dose values as reported by the modality (RDSR, MPPS or the
-- console), checked against the centre's own reference levels set by its physicist (none ship); protocols chosen by the radiologist from the centre's library.
create table if not exists exam_protocols (
  org_id text not null, exam_id text not null, protocol_code text not null, contrast boolean not null, note text,
  decided_by text not null, decided_at timestamptz not null, history jsonb not null default '[]', primary key (org_id, exam_id)
);
create table if not exists dose_records (
  org_id text not null, id text not null, exam_id text not null, patient_key text not null, modality text not null, service_code text,
  source text not null check (source in ('RDSR','MPPS','CONSOLE')), ctdivol_mgy numeric, dlp_mgycm numeric, dap_gycm2 numeric, fluoro_seconds numeric,
  recorded_by text not null, recorded_at timestamptz not null, primary key (org_id, id), unique (org_id, exam_id, source)
);
create index if not exists dose_records_patient on dose_records (org_id, patient_key, recorded_at desc);
create table if not exists dose_alerts (
  org_id text not null, id text not null, exam_id text not null, dose_record_id text not null, metric text not null, value numeric not null, level numeric not null,
  level_set_by text not null, state text not null check (state in ('OPEN','REVIEWED')), reviewed_by text, review_note text, reviewed_at timestamptz,
  created_at timestamptz not null, primary key (org_id, id)
);
do $$ declare t text; begin
  foreach t in array array['exam_protocols','dose_records','dose_alerts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
    execute format('grant select, insert, update on %I to rm_app', t);
  end loop;
end $$;
