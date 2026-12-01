-- E46 Event and Messaging (inbound side) and E18 Referral (consumer), additive. Everything here is dormant until the organisation switches the launch-locked flag
-- radiology.inbound_inbox on with gate evidence; nothing is created or changed in existing tables.
create table inbound_events (
  id bigserial primary key, org_id text not null,                       -- the receiving organisation
  source text not null, event_id text not null, event_type text not null,
  state text not null check (state in ('PROCESSED','FAILED','DEAD','IGNORED')),
  attempts int not null default 0, next_attempt_at timestamptz not null default now(), last_error text,
  payload jsonb not null,                                               -- the envelope as received (ids and codes only; no examination text, no names)
  received_at timestamptz not null default now(), processed_at timestamptz,
  unique (org_id, source, event_id)
);
create index inbound_events_due on inbound_events (state, next_attempt_at) where state = 'FAILED';

-- What the imaging centre knows about a referral issued elsewhere: an announcement, never a substitute for the claim with the patient's reference.
create table referral_intake (
  org_id text not null, source text not null, referral_id text not null,                     -- referral_id without the ':vN' suffix
  version int not null, status text not null check (status in ('RECEIVED','CANCELLED','SUPERSEDED')),
  modality text, priority text, valid_until timestamptz, digest_sha256 text, trust_level text,
  consent_token_hash text,                                                                  -- hash only: the token is a credential
  patient_ref text, cancel_reason text, first_seen_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  primary key (org_id, source, referral_id)
);
do $$ declare t text; begin
  foreach t in array array['inbound_events','referral_intake'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
  end loop;
end $$;
grant select, insert, update on inbound_events, referral_intake to rm_app;
grant usage, select on all sequences in schema public to rm_app;
