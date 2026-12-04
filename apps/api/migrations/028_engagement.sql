-- S02 waitlist, S07 follow-up reminders, S08 feedback (4 Dec 2026, additive; wave 2 wc-radiology) on KVF `waitlist` and @kiorex/engines followupReminders
-- and feedback. Messages go through the one notification port (hub templates radiology.waitlist_offer / recall_reminder / review_invitation, contracts 1.60.0)
-- and only to patients who agreed to non-transactional messages. Rows hold ids, dates and scores; free text only in the patient's own comment.
create table if not exists patient_messaging_consent (
  org_id text not null, patient_key text not null, consent boolean not null, opted_out boolean not null default false,
  source text not null check (source in ('STAFF','PATIENT_APP','HUB_OPT_OUT')), recorded_by text not null, recorded_at timestamptz not null,
  primary key (org_id, patient_key)
);
create table if not exists waitlist_entries (
  org_id text not null, id text not null, patient_key text not null, service_id text not null, equipment_id text,
  priority text not null check (priority in ('URGENT','SOON','ROUTINE')), state text not null check (state in ('WAITING','OFFERED','BOOKED','REMOVED')),
  joined_at timestamptz not null, earliest timestamptz, latest timestamptz, weekdays int[] not null default '{}',
  referral_id text, referral_item_id text, booking_id text, removed_reason text, created_by text not null, primary key (org_id, id)
);
create unique index if not exists waitlist_one_open on waitlist_entries (org_id, patient_key, service_id) where state in ('WAITING','OFFERED');
create table if not exists slot_offers (
  org_id text not null, id text not null, slot_ref text not null, entry_id text not null, patient_key text not null, service_id text not null, equipment_id text not null,
  starts_at timestamptz not null, ends_at timestamptz not null, offered_at timestamptz not null, expires_at timestamptz not null,
  state text not null check (state in ('OPEN','ACCEPTED','TAKEN','DECLINED','LAPSED')), booking_id text, answered_at timestamptz, primary key (org_id, id)
);
create index if not exists slot_offers_slot on slot_offers (org_id, slot_ref);
-- one acceptance per freed slot, whatever the race
create unique index if not exists slot_offers_one_accept on slot_offers (org_id, slot_ref) where state = 'ACCEPTED';
create table if not exists recall_attempts (
  org_id text not null, idempotency_key text not null, rule_id text not null, followup_id text not null, patient_key text not null,
  due_on date not null, sent_on date not null, primary key (org_id, idempotency_key)
);
create table if not exists feedback_responses (
  org_id text not null, id text not null, booking_id text not null, patient_key text not null, survey_version int not null, answers jsonb not null,
  nps int, low boolean not null, channel text not null check (channel in ('PATIENT_APP','STAFF')), submitted_at timestamptz not null,
  primary key (org_id, id), unique (org_id, booking_id)
);
create table if not exists complaints (
  org_id text not null, id text not null, booking_id text not null, patient_key text not null, source text not null check (source in ('LOW_SCORE','DIRECT')),
  state text not null check (state in ('OPEN','ACKNOWLEDGED','RESOLVED','CLOSED')), opened_at timestamptz not null, ack_due_at timestamptz not null,
  resolve_due_at timestamptz not null, history jsonb not null default '[]', reopen_count int not null default 0, primary key (org_id, id), unique (org_id, booking_id)
);
do $$ declare t text; begin
  foreach t in array array['patient_messaging_consent','waitlist_entries','slot_offers','recall_attempts','feedback_responses','complaints'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
    execute format('grant select, insert, update on %I to rm_app', t);
  end loop;
end $$;
