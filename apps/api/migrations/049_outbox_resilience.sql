-- F-03 follow-up (V20.2 section 12): the outbound outbox keeps a failing row for a wall-clock horizon (default 72 h) instead of 8 attempts (about 4 minutes). Additive only.
-- created_at is the horizon anchor (existing rows get the migration time: they are never killed earlier than before). horizon_started_at is set by an audited operator
-- replay, so a replayed dead letter gets a fresh horizon instead of dying on its first failure.
alter table outbox add column if not exists created_at timestamptz not null default now();
alter table outbox add column if not exists horizon_started_at timestamptz;
create index if not exists outbox_pending_due on outbox (next_attempt_at) where status = 'PENDING';
