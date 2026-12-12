import { randomUUID } from "node:crypto";
import { inventoryCore } from "@kiorly/engines";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { requireFeature } from "./pacs-integration.ts";
import { getConfig } from "./setup.ts";

/**
 * S10 consumables (Radiology side: contrast media, syringes, needles, film) on @kiorly/engines `inventoryCore`. The rules are the engine's: lot and expiry
 * required when an item tracks them, FEFO picking, expired and quarantined lots never consumed (a safety control), kits per procedure all-or-nothing,
 * adjustments with a reason, expiry write-off, near-expiry list, min/max reorder suggestions, usage per procedure. This file stores items, lots and the
 * append-only movement ledger and replays them into the engine for each operation (the ledger is the only truth for stock on hand; no running balance).
 * A kit shortfall never blocks a clinical step: it is recorded for the stock keeper. radiology.inventory ON by default.
 */
const FLAG = "radiology.inventory";
type Inv = inventoryCore.Inventory;
const conv = (e: unknown): never => { const code = (e as { code?: string }).code; throw new DomainError(code && /^[A-Z_]+$/.test(code) ? code : "INVALID_INPUT", (e as Error).message); };
const asDay = (v: unknown) => (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}` : v ? String(v).slice(0, 10) : undefined);

/** Builds the engine's view of one organisation from the stored rows (items, lots, ledger in order). */
async function hydrate(c: Tx, orgId: string): Promise<Inv> {
  const inv = new inventoryCore.Inventory();
  for (const r of (await c.query("select * from stock_items where org_id=$1", [orgId])).rows)
    inv.defineItem({ sku: r.sku, orgRef: orgId, name: r.name, unit: r.unit, tracksLots: r.tracks_lots, tracksExpiry: r.tracks_expiry, min: r.min_qty, max: r.max_qty, ...(r.unit_cost_minor !== null ? { unitCostMinor: Number(r.unit_cost_minor) } : {}), ...(r.supplier_ref ? { supplierRef: r.supplier_ref } : {}) });
  const raw = inv as unknown as { lots: Map<string, inventoryCore.Lot>; ledger: inventoryCore.Movement[]; keys: Set<string>; seq: number };
  for (const l of (await c.query("select * from stock_lots where org_id=$1", [orgId])).rows)
    raw.lots.set(l.lot_id, { lotId: l.lot_id, sku: l.sku, orgRef: orgId, locationRef: l.location_ref, ...(l.lot_no ? { lotNo: l.lot_no } : {}), ...(l.expires_on ? { expiresOn: asDay(l.expires_on)! } : {}), state: l.state });
  for (const m of (await c.query("select * from stock_movements where org_id=$1 order by seq", [orgId])).rows) {
    raw.ledger.push({ seq: Number(m.seq), orgRef: orgId, lotId: m.lot_id, sku: m.sku, locationRef: m.location_ref, kind: m.kind, qty: m.qty, at: new Date(m.at).toISOString(), byRef: m.by_ref, ...(m.reason ? { reason: m.reason } : {}), ...(m.procedure_ref ? { procedureRef: m.procedure_ref } : {}), idempotencyKey: m.idempotency_key });
    raw.keys.add(`${orgId}\u0000${m.idempotency_key}`); raw.seq = Math.max(raw.seq, Number(m.seq));
  }
  return inv;
}
/** Persists what the engine added in this operation (new lots and movements after `fromSeq`). */
async function persist(c: Tx, orgId: string, inv: Inv, fromSeq: number) {
  const raw = inv as unknown as { lots: Map<string, inventoryCore.Lot> };
  for (const l of raw.lots.values()) await c.query("insert into stock_lots(org_id,lot_id,sku,location_ref,lot_no,expires_on,state) values($1,$2,$3,$4,$5,$6,$7) on conflict (org_id,lot_id) do update set state=excluded.state",
    [orgId, l.lotId, l.sku, l.locationRef, l.lotNo ?? null, l.expiresOn ?? null, l.state]);
  const fresh = inv.movements(orgId).filter((m) => m.seq > fromSeq);
  for (const m of fresh) await c.query("insert into stock_movements(org_id,lot_id,sku,location_ref,kind,qty,at,by_ref,reason,procedure_ref,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (org_id,idempotency_key) do nothing",
    [orgId, m.lotId, m.sku, m.locationRef, m.kind, m.qty, m.at, m.byRef, m.reason ?? null, m.procedureRef ?? null, m.idempotencyKey]);
  return fresh;
}

export function inventoryApi(d: Deps) {
  const { db } = d;
  /** Runs one engine operation under the organisation's stock lock and stores its result. */
  async function op<T>(p: Principal, perm: string, f: (inv: Inv, c: Tx) => T | Promise<T>): Promise<T & { movements?: number }> {
    requirePermission(p, perm);
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG);
      await c.query("select pg_advisory_xact_lock(hashtext($1))", [`stock:${p.orgId}`]);
      const inv = await hydrate(c, p.orgId); const before = inv.movements(p.orgId).reduce((s, m) => Math.max(s, m.seq), 0);
      let out: T; try { out = await f(inv, c); } catch (e) { if (e instanceof DomainError) throw e; return conv(e); }
      const fresh = await persist(c, p.orgId, inv, before);
      return { ...(out as object), movements: fresh.length } as T & { movements?: number };
    });
  }
  const today = () => d.now().slice(0, 10);

  async function defineStockItem(p: Principal, i: { sku?: unknown; name?: unknown; unit?: unknown; tracksLots?: unknown; tracksExpiry?: unknown; min?: unknown; max?: unknown; unitCostMinor?: unknown; supplierRef?: unknown }) {
    return op(p, "radiology.admin", async (inv, c) => {
      const item = { sku: String(i.sku ?? ""), orgRef: p.orgId, name: String(i.name ?? ""), unit: String(i.unit ?? ""), tracksLots: !!i.tracksLots, tracksExpiry: !!i.tracksExpiry, min: Number(i.min ?? 0), max: Number(i.max ?? 0),
        ...(i.unitCostMinor !== undefined ? { unitCostMinor: Number(i.unitCostMinor) } : {}), ...(typeof i.supplierRef === "string" ? { supplierRef: i.supplierRef } : {}) };
      if (!/^[A-Za-z0-9_.-]{2,40}$/.test(item.sku) || !item.name.trim() || !item.unit.trim()) throw new DomainError("INVALID_INPUT", "sku, name and unit are required");
      if (!inv.item(p.orgId, item.sku)) inv.defineItem(item);
      await c.query("insert into stock_items(org_id,sku,name,unit,tracks_lots,tracks_expiry,min_qty,max_qty,unit_cost_minor,supplier_ref) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (org_id,sku) do update set name=excluded.name, unit=excluded.unit, min_qty=excluded.min_qty, max_qty=excluded.max_qty, unit_cost_minor=excluded.unit_cost_minor, supplier_ref=excluded.supplier_ref",
        [p.orgId, item.sku, item.name.trim(), item.unit.trim(), item.tracksLots, item.tracksExpiry, item.min, item.max, item.unitCostMinor ?? null, item.supplierRef ?? null]);
      await audit(c, p.orgId, p.userId, "STOCK_ITEM_SAVED", "stock_item", item.sku, {});
      return { sku: item.sku };
    });
  }
  async function receiveStock(p: Principal, i: { sku?: unknown; locationRef?: unknown; qty?: unknown; lotNo?: unknown; expiresOn?: unknown; idempotencyKey?: unknown }) {
    return op(p, "radiology.equipment.manage", async (inv, c) => {
      // a retried receipt (same idempotency key) returns the lot the first one created and posts nothing
      const key = String(i.idempotencyKey ?? `recv:${randomUUID()}`);
      const prior = (await c.query("select lot_id from stock_movements where org_id=$1 and idempotency_key=$2", [p.orgId, key])).rows[0]; if (prior) return { lotId: prior.lot_id as string };
      const lot = inv.receive({ orgRef: p.orgId, sku: String(i.sku), locationRef: String(i.locationRef ?? "main"), qty: Number(i.qty), ...(typeof i.lotNo === "string" ? { lotNo: i.lotNo } : {}), ...(typeof i.expiresOn === "string" ? { expiresOn: i.expiresOn } : {}),
        at: d.now(), byRef: p.userId, idempotencyKey: key, lotId: `lot_${randomUUID().slice(0, 12)}` });
      return { lotId: lot.lotId };
    });
  }
  async function consumeStock(p: Principal, i: { sku?: unknown; locationRef?: unknown; qty?: unknown; examId?: unknown; idempotencyKey?: unknown }) {
    return op(p, "radiology.acquire", (inv) => ({ used: inv.consume({ orgRef: p.orgId, sku: String(i.sku), locationRef: String(i.locationRef ?? "main"), qty: Number(i.qty), on: today(), at: d.now(), byRef: p.userId,
      idempotencyKey: String(i.idempotencyKey ?? `use:${randomUUID()}`), ...(typeof i.examId === "string" ? { procedureRef: i.examId } : {}) }).map((m) => ({ lotId: m.lotId, qty: -m.qty })) }));
  }
  /** The kit for the exam's procedure (config inventory_kits: service code -> lines), all or nothing; a shortfall is recorded, the exam is never blocked. */
  async function consumeKitForExam(p: Principal, examId: string, locationRef = "main") {
    return op(p, "radiology.acquire", async (inv, c) => {
      const ex = (await c.query("select e.id, s.code from exams e join bookings b on b.id=e.booking_id join services s on s.id=b.service_id where e.id=$1", [examId])).rows[0]; if (!ex) throw new DomainError("NOT_FOUND", "exam");
      const kits = await getConfig<Record<string, { sku: string; qty: number }[]>>(c, p.orgId, "inventory_kits", {});
      const lines = kits[ex.code]; if (!lines?.length) return { kit: false, used: [] as { lotId: string; qty: number }[] };
      try { return { kit: true, used: inv.consumeKit({ procedureCode: ex.code, orgRef: p.orgId, lines }, { orgRef: p.orgId, locationRef, on: today(), at: d.now(), byRef: p.userId, procedureRef: examId, idempotencyKey: `kit:${examId}` }).map((m) => ({ lotId: m.lotId, qty: -m.qty })) }; }
      catch (e) { await audit(c, p.orgId, p.userId, "KIT_SHORTFALL", "exam", examId, { code: (e as { code?: string }).code ?? "ERROR" }); return { kit: true, shortfall: true, used: [] as { lotId: string; qty: number }[] }; }
    });
  }
  async function setLotState(p: Principal, lotId: string, state: unknown, reason: unknown) {
    if (typeof reason !== "string" || reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a reason is required");
    return op(p, "radiology.equipment.manage", async (inv, c) => { inv.setLotState(p.orgId, lotId, state as inventoryCore.LotState); await audit(c, p.orgId, p.userId, `LOT_${state}`, "stock_lot", lotId, { reason }); return { lotId, state }; });
  }
  async function adjustStock(p: Principal, lotId: string, i: { delta?: unknown; reason?: unknown; idempotencyKey?: unknown }) {
    return op(p, "radiology.equipment.manage", (inv) => { inv.adjust({ orgRef: p.orgId, lotId, delta: Number(i.delta), reason: String(i.reason ?? ""), at: d.now(), byRef: p.userId, idempotencyKey: String(i.idempotencyKey ?? `adj:${randomUUID()}`) }); return { lotId, onHand: inv.onHandLot(p.orgId, lotId) }; });
  }
  /** Writes off expired lots (the engine never consumes them anyway) and lists what is close to expiry, what to reorder and stock on hand. */
  async function stockOverview(p: Principal, q: { nearDays?: number; expire?: boolean } = {}) {
    return op(p, q.expire ? "radiology.equipment.manage" : "radiology.view", (inv) => {
      const expired = q.expire ? inv.expireLots(p.orgId, today(), d.now(), p.userId).length : 0;
      const items = [...new Set(inv.movements(p.orgId).map((m) => m.sku))];
      return { expiredWrittenOff: expired, nearExpiry: inv.nearExpiry(p.orgId, today(), q.nearDays ?? 60), reorder: inv.reorderSuggestions(p.orgId, today()), onHand: items.map((sku) => ({ sku, qty: inv.onHand(p.orgId, sku) })) };
    });
  }
  async function stockUsage(p: Principal, from: string, to: string) { return op(p, "radiology.admin", (inv) => ({ usage: inv.usageByProcedure(p.orgId, from, to) })); }
  return { defineStockItem, receiveStock, consumeStock, consumeKitForExam, setLotState, adjustStock, stockOverview, stockUsage };
}
