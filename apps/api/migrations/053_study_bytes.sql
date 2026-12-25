-- G01 S09 R037/R039: the stored size of a study, recorded when the study is ingested through this product. Additive, nullable: a study whose size was never
-- recorded (pulled from an outside PACS, or ingested before this column) has an UNKNOWN size, never zero. No backfill.
alter table study_refs add column if not exists bytes bigint check (bytes is null or bytes >= 0);
