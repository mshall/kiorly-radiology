-- S08 public rating from Kiorex (contracts 1.67.0 ProviderRatingUpdated, 4 Dec 2026, additive): the latest aggregate per ratingId (ids and numbers only),
-- the event ids seen (idempotency) and the low-score reviews to look at (an opaque Kiorex review id, no text, no patient).
create table if not exists provider_ratings (
  org_id text not null, rating_id text not null, provider_ref text not null, average numeric not null, count int not null, distribution jsonb not null,
  dimensions jsonb not null, updated_at timestamptz not null, last_event_id text not null, primary key (org_id, rating_id)
);
create table if not exists provider_rating_events (org_id text not null, event_id text not null, received_at timestamptz not null, primary key (org_id, event_id));
create table if not exists rating_low_scores (
  org_id text not null, review_ref text not null, rating_id text not null, received_at timestamptz not null, status text not null default 'OPEN' check (status in ('OPEN','DONE')),
  done_by text, note text, primary key (org_id, review_ref)
);
do $$ declare t text; begin
  foreach t in array array['provider_ratings','provider_rating_events','rating_low_scores'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
    execute format('grant select, insert, update on %I to rm_app', t);
  end loop;
end $$;
