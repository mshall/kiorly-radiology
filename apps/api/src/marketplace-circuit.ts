/**
 * Stage 1 of the marketplace/provider separation: timeout + circuit breaker for NON-ESSENTIAL calls from Kiorly Dental to the marketplace API.
 * Non-essential = the practice can lose the call without stopping care or billing (reviews and medical-travel agency requests, which share one client). Essential calls (the connection
 * intake, the outbox webhook delivery, the Passport identity lookups) keep their own timeouts and are not routed through here.
 *
 * Closed -> open after `threshold` consecutive failures (network error, timeout or HTTP 5xx; a 4xx is the marketplace working) -> while open every call fails
 * fast (callers already treat a failed fetch as "Kiorly could not be reached") -> after the cooldown one probe is let through; success closes, failure re-opens.
 * Per port, in process memory. Logs carry the port name and counts only.
 */
export type MarketplacePort = "PARTNER_API";
interface PortState { failures: number; openedAt: number | null; probing: boolean; opened: number; shortCircuited: number }
const ports = new Map<MarketplacePort, PortState>();
const st = (p: MarketplacePort): PortState => { let s = ports.get(p); if (!s) { s = { failures: 0, openedAt: null, probing: false, opened: 0, shortCircuited: 0 }; ports.set(p, s); } return s; };
const num = (name: string, d: number) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : d; };

export class MarketplaceCircuitOpenError extends Error { readonly code = "MARKETPLACE_CIRCUIT_OPEN"; readonly port: MarketplacePort; constructor(port: MarketplacePort) { super(`marketplace port ${port} circuit open`); this.name = "MarketplaceCircuitOpenError"; this.port = port; } }
export function marketplaceCircuitStats(): Record<string, { open: boolean; failures: number; timesOpened: number; shortCircuited: number }> { const o: Record<string, { open: boolean; failures: number; timesOpened: number; shortCircuited: number }> = {}; for (const [p, s] of ports) o[p] = { open: s.openedAt != null, failures: s.failures, timesOpened: s.opened, shortCircuited: s.shortCircuited }; return o; }
export function resetMarketplaceCircuitsForTests(): void { ports.clear(); }

/** A fetch with a default timeout and the per-port breaker; pass it where a product accepts an injected `fetch`. */
export function guardedFetch(port: MarketplacePort, o: { fetchImpl?: typeof fetch; now?: () => number; timeoutMs?: number; log?: (line: string) => void } = {}): typeof fetch {
  const now = o.now ?? Date.now; const log = o.log ?? ((l: string) => console.warn(JSON.stringify({ name: "marketplace_circuit", msg: l })));
  return (async (input: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
    const s = st(port);
    if (s.openedAt != null) { if (now() - s.openedAt < num("KIORLY_MARKETPLACE_BREAKER_COOLDOWN_MS", 30_000) || s.probing) { s.shortCircuited++; throw new MarketplaceCircuitOpenError(port); } s.probing = true; }
    const fail = () => { s.failures++; s.probing = false; if (s.openedAt != null || s.failures >= num("KIORLY_MARKETPLACE_BREAKER_THRESHOLD", 5)) { if (s.openedAt == null) { s.opened++; log(`port ${port} circuit opened after ${s.failures} consecutive failures`); } s.openedAt = now(); } };
    try {
      const res = await (o.fetchImpl ?? fetch)(input, { ...init, signal: init.signal ?? AbortSignal.timeout(o.timeoutMs ?? 5000) });
      if (res.status >= 500) { fail(); return res; }
      if (s.openedAt != null) log(`port ${port} closed after probe`);
      s.failures = 0; s.openedAt = null; s.probing = false; return res;
    } catch (e) { fail(); throw e; }
  }) as typeof fetch;
}
