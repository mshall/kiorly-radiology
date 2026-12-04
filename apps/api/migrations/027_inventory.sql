-- S10 consumables (4 Dec 2026, additive; wave 2 wc-radiology) on @kiorex/engines inventoryCore: items, lots with expiry, an append-only movement ledger
-- (the only truth for stock on hand), FEFO picking, expired and quarantined lots never used, kits per procedure, reorder suggestions. No patient data.
create table if not exists stock_items (
  org_id text not null, sku text not null, name text not null, unit text not null, tracks_lots boolean not null, tracks_expiry boolean not null,
  min_qty int not null, max_qty int not null, unit_cost_minor bigint, supplier_ref text, primary key (org_id, sku)
);
create table if not exists stock_lots (
  org_id text not null, lot_id text not null, sku text not null, location_ref text not null, lot_no text, expires_on date, state text not null check (state in ('AVAILABLE','QUARANTINED')),
  primary key (org_id, lot_id)
);
create table if not exists stock_movements (
  org_id text not null, seq bigserial, lot_id text not null, sku text not null, location_ref text not null, kind text not null, qty int not null, at timestamptz not null,
  by_ref text not null, reason text, procedure_ref text, idempotency_key text not null, primary key (org_id, seq), unique (org_id, idempotency_key)
);
create or replace function stock_movements_append_only() returns trigger language plpgsql as $$ begin raise exception 'stock movements are append-only'; end $$;
drop trigger if exists stock_movements_no_change on stock_movements;
create trigger stock_movements_no_change before update or delete on stock_movements for each row execute function stock_movements_append_only();
do $$ declare t text; begin
  foreach t in array array['stock_items','stock_lots','stock_movements'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (org_id = current_setting(''app.org_id'', true)) with check (org_id = current_setting(''app.org_id'', true))', t);
  end loop;
end $$;
grant select, insert, update on stock_items, stock_lots to rm_app;
grant select, insert on stock_movements to rm_app;
grant usage on sequence stock_movements_seq_seq to rm_app;
