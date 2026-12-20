-- Hold channel enum value takes the Kiorly spelling (libs cutover, contracts 2.0.0). Idempotent; constraint found by definition.
do $$
declare r record; stem text := 'KIOREX';
begin
  for r in select k.conname from pg_constraint k where k.conrelid = 'booking_holds'::regclass and k.contype = 'c' and pg_get_constraintdef(k.oid) like '%' || stem || '_APP%' loop
    execute format('alter table booking_holds drop constraint %I', r.conname);
  end loop;
  update booking_holds set channel = replace(channel, stem || '_APP', 'KIORLY_APP') where channel like stem || '_APP';
  if not exists (select 1 from pg_constraint k where k.conrelid = 'booking_holds'::regclass and k.conname = 'booking_holds_channel_check') then
    alter table booking_holds add constraint booking_holds_channel_check check (channel in ('KIORLY_APP','WEB_WIDGET','STAFF'));
  end if;
end $$;
