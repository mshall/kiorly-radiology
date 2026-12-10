-- Registration mode and its details (see registration.ts); null for a routine record. Additive.
alter table patients add column registration jsonb;
