-- A telephone number is a contact point, not a condition of care (V4.3 section 21). Unknown stays null; nothing is filled in.
alter table patients alter column phone_hash drop not null;
