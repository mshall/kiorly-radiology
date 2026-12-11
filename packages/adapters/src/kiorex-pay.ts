import { DomainError } from "@kiorly/radiology-domain";
import type { PayPort } from "@kiorly/radiology-domain";

/** Kiorex Pay REST adapter. Charges and refunds always carry the caller's idempotency key. TEST MODE ONLY until the founder enables live (no live keys exist in this repo). */
export interface PayOptions { baseUrl: string; apiKey: string; fetch?: typeof fetch; timeoutMs?: number }
export class MarketplacePayAdapter implements PayPort {
  private readonly o: Required<Omit<PayOptions, "fetch">> & { fetch: typeof fetch };
  constructor(o: PayOptions) {
    if (!o.baseUrl || !o.apiKey) throw new DomainError("PAY_CONFIG", "baseUrl and apiKey are required (no defaults)");
    if (/live/i.test(o.apiKey)) throw new DomainError("PAY_CONFIG", "live keys are refused: this adapter is test-mode only until the founder enables live payments");
    this.o = { timeoutMs: 10_000, fetch: globalThis.fetch, ...o, baseUrl: o.baseUrl.replace(/\/$/, "") };
  }
  private async post(path: string, key: string, body: unknown) {
    let res: Response;
    try { res = await this.o.fetch(this.o.baseUrl + path, { method: "POST", headers: { authorization: `Bearer ${this.o.apiKey}`, "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(body), signal: AbortSignal.timeout(this.o.timeoutMs) }); }
    catch { throw new DomainError("PAY_UNAVAILABLE", "payment service not reachable"); }
    if (res.status >= 500) throw new DomainError("PAY_UNAVAILABLE", `payment service error ${res.status}`);
    if (!res.ok) throw new DomainError("PAY_REJECTED", `payment refused (${res.status})`);
    return res.json() as Promise<any>;
  }
  async createCharge(i: Parameters<PayPort["createCharge"]>[0]) {
    const out = await this.post("/v1/charges", i.idempotencyKey, { organizationId: i.organizationId, reference: i.bookingId, amountMinor: i.amountMinor, currency: i.currency });
    if (!out?.id) throw new DomainError("PAY_REJECTED", "no charge id returned");
    return { chargeId: String(out.id) };
  }
  async refund(i: Parameters<PayPort["refund"]>[0]) {
    const out = await this.post(`/v1/charges/${encodeURIComponent(i.chargeId)}/refunds`, i.idempotencyKey, { amountMinor: i.amountMinor });
    if (!out?.id) throw new DomainError("PAY_REJECTED", "no refund id returned");
    return { refundId: String(out.id) };
  }
}
