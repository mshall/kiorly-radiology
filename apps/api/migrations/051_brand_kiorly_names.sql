-- Brand rename at database level (founder, 20 Dec 2026): every column, index and constraint that carries the previous brand spelling takes
-- the Kiorly spelling, and the stored labels and keys follow. Found by pattern in pg_catalog; idempotent.
-- The hold channel check on booking_holds is left alone: it mirrors the pinned @kiorly/contracts VerticalBookingHeld enum.
do $$
declare
  stem text := 'kiorex';
  upper_stem text := 'KIOREX';
  r record;
begin
  for r in select k.conrelid::regclass::text as rel, k.conname as con, pg_get_constraintdef(k.oid) as def from pg_constraint k
           where k.connamespace = current_schema()::regnamespace and k.contype = 'c' and pg_get_constraintdef(k.oid) like '%' || upper_stem || '%'
             and k.conrelid <> 'booking_holds'::regclass loop
    execute format('alter table %s drop constraint %I', r.rel, r.con);
    update bookings set channel = replace(channel, upper_stem, 'KIORLY') where channel like '%' || upper_stem || '%';
    execute format('alter table %s add constraint %I %s', r.rel, replace(r.con, stem, 'kiorly'), replace(r.def, upper_stem, 'KIORLY'));
  end loop;
  for r in select c.relname as rel, a.attname as col from pg_attribute a join pg_class c on c.oid = a.attrelid
           where c.relnamespace = current_schema()::regnamespace and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped and a.attname like '%' || stem || '%' loop
    execute format('alter table %I rename column %I to %I', r.rel, r.col, replace(r.col, stem, 'kiorly'));
  end loop;
  for r in select c.relname as rel, k.conname as con from pg_constraint k join pg_class c on c.oid = k.conrelid
           where c.relnamespace = current_schema()::regnamespace and k.conname like '%' || stem || '%' loop
    execute format('alter table %I rename constraint %I to %I', r.rel, r.con, replace(r.con, stem, 'kiorly'));
  end loop;
  for r in select i.relname as idx from pg_class i where i.relnamespace = current_schema()::regnamespace and i.relkind = 'i' and i.relname like '%' || stem || '%' loop
    execute format('alter index %I rename to %I', r.idx, replace(r.idx, stem, 'kiorly'));
  end loop;
  update config_versions set key = replace(key, stem, 'kiorly') where key like '%' || stem || '%';
  update inbound_events set source = replace(source, stem, 'kiorly') where source like '%' || stem || '%';
  update referrals set record = jsonb_set(record, '{document,source}', to_jsonb(replace(record #>> '{document,source}', upper_stem, 'KIORLY'))) where record #>> '{document,source}' like '%' || upper_stem || '%';
end $$;
