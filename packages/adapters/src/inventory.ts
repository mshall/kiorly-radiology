import { DomainError } from "@kiorly/radiology-domain";

/** Consumables (contrast, film, gel) port. A stock-out or contrast-expiry never silently proceeds: it surfaces as a booking-level warning. */
export interface InventoryPort {
  reserve(i: { idempotencyKey: string; branchId: string; sku: string; quantity: number }): Promise<{ reserved: boolean; reason?: "OUT_OF_STOCK" | "EXPIRED" }>;
  consume(i: { idempotencyKey: string; branchId: string; sku: string; quantity: number }): Promise<void>;
}
/** In-memory implementation: tests and local development. Not a replacement for the Inventory engine of the products. */
export class InMemoryInventory implements InventoryPort {
  private stock = new Map<string, { qty: number; expires?: string }>(); private done = new Set<string>(); private reservedKeys = new Map<string, number>();
  private readonly now: () => string;
  constructor(now: () => string) { this.now = now; }
  load(branchId: string, sku: string, qty: number, expires?: string) { this.stock.set(`${branchId}:${sku}`, { qty, expires }); }
  available(branchId: string, sku: string) { return this.stock.get(`${branchId}:${sku}`)?.qty ?? 0; }
  async reserve(i: { idempotencyKey: string; branchId: string; sku: string; quantity: number }) {
    if (i.quantity <= 0 || !Number.isInteger(i.quantity)) throw new DomainError("INVENTORY_INPUT", "quantity must be a positive integer");
    if (this.reservedKeys.has(i.idempotencyKey)) return { reserved: true };
    const s = this.stock.get(`${i.branchId}:${i.sku}`);
    if (!s || s.qty < i.quantity) return { reserved: false, reason: "OUT_OF_STOCK" as const };
    if (s.expires && s.expires <= this.now()) return { reserved: false, reason: "EXPIRED" as const };
    s.qty -= i.quantity; this.reservedKeys.set(i.idempotencyKey, i.quantity); return { reserved: true };
  }
  async consume(i: { idempotencyKey: string }) { this.done.add(i.idempotencyKey); }
}
