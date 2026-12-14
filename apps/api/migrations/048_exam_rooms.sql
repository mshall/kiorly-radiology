-- Enterprise §29: exam-room occupancy independent of the machine (additive; nullable, so every existing machine and slot is unaffected).
-- A machine may be placed in a room; two different machines in the same room cannot hold overlapping active slots. The application checks first
-- with the domain rule (checkRoomSlot) and answers ROOM_UNAVAILABLE; this exclusion constraint is the concurrency backstop (23P01 -> SLOT_UNAVAILABLE).
alter table equipment add column if not exists room_id text;
alter table equipment_slots add column if not exists room_id text;
alter table equipment_slots add constraint equipment_slots_room_excl
  exclude using gist (org_id with =, room_id with =, during with &&) where (active and room_id is not null);
