/**
 * DS-2 SP-6 stage 1 for Kiorly Radiology: timeout + circuit breaker for NON-ESSENTIAL calls from Radiology to the Kiorly marketplace API.
 * Copied from the Clinic pattern (apps/api/src/marketplace/marketplace-circuit.ts): a non-essential call is one the centre can lose without
 * stopping care or billing. Today that is the Kiorly Connect intake request (kiorly-connect.ts, port CONNECT_INTAKE): the centre can retry it.
 * Essential calls (the `config_versions` flag read, the durable comms outbox dispatcher and HTTP transport in main.ts, the outbox webhook,
 * payment callbacks) keep their own timeouts and retry handling and are NOT routed through here.
 *
 * Behaviour: closed -> open after `threshold` consecutive failures (network error, timeout, or HTTP 5xx; a 4xx is the marketplace working and
 * counts as success) -> while open every call fails fast with {@link MarketplaceCircuitOpenError} (the caller answers honestly that the
 * marketplace is temporarily unavailable) -> after `cooldownMs` one probe is let through (half-open); success closes, failure re-opens.
 * Per port, in process memory. Logs carry the port name and counts only: no URL, no body, no identifiers.
 * Env: KIORLY_MARKETPLACE_BREAKER_THRESHOLD (default 3), KIORLY_MARKETPLACE_BREAKER_COOLDOWN_MS (default 300000 = 5 minutes).
 */
export type MarketplacePort = "CONNECT_INTAKE";

export class MarketplaceCircuitOpenError extends Error {
  readonly code = "MARKETPLACE_CIRCUIT_OPEN";
  readonly port: MarketplacePort;
  constructor(port: MarketplacePort) {
    super(`marketplace port ${port} circuit open`);
    this.name = "MarketplaceCircuitOpenError";
    this.port = port;
  }
}

type PortState = { failures: number; openedAt: number | null; probing: boolean; opened: number; shortCircuited: number };
const ports = new Map<MarketplacePort, PortState>();
const log = { warn: (m: string) => console.error(m), info: (m: string) => console.log(m) };

function state(port: MarketplacePort): PortState {
  let s = ports.get(port);
  if (!s) { s = { failures: 0, openedAt: null, probing: false, opened: 0, shortCircuited: 0 }; ports.set(port, s); }
  return s;
}

function num(name: string, dflt: number): number {
  const raw = process.env[name]; if (raw === undefined || raw.trim() === "") return dflt;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}
export const breakerThreshold = (): number => num("KIORLY_MARKETPLACE_BREAKER_THRESHOLD", 3);
export const breakerCooldownMs = (): number => num("KIORLY_MARKETPLACE_BREAKER_COOLDOWN_MS", 5 * 60 * 1000);

export function marketplaceCircuitStats(): Record<string, { open: boolean; probing: boolean; failures: number; timesOpened: number; shortCircuited: number }> {
  const out: Record<string, { open: boolean; probing: boolean; failures: number; timesOpened: number; shortCircuited: number }> = {};
  for (const [p, s] of ports) out[p] = { open: s.openedAt != null, probing: s.probing, failures: s.failures, timesOpened: s.opened, shortCircuited: s.shortCircuited };
  return out;
}

/** Test seam: forget every port state (all circuits closed again). */
export function resetMarketplaceCircuitsForTests(): void { ports.clear(); }

/** fetch with a default timeout and the per-port breaker. Throws {@link MarketplaceCircuitOpenError} when open (no network call is made). */
export async function breakerFetch(
  port: MarketplacePort,
  input: string | URL,
  init: RequestInit & { timeoutMs?: number } = {},
  deps: { fetchImpl?: typeof fetch; now?: () => number; threshold?: number; cooldownMs?: number } = {},
): Promise<Response> {
  const now = deps.now ?? Date.now;
  const threshold = deps.threshold ?? breakerThreshold();
  const cooldownMs = deps.cooldownMs ?? breakerCooldownMs();
  const s = state(port);
  if (s.openedAt != null) {
    if (now() - s.openedAt < cooldownMs || s.probing) {
      s.shortCircuited++;
      throw new MarketplaceCircuitOpenError(port);
    }
    s.probing = true; // half-open: exactly one probe is let through
  }
  const { timeoutMs, ...rest } = init;
  try {
    const res = await (deps.fetchImpl ?? fetch)(input, { ...rest, signal: rest.signal ?? AbortSignal.timeout(timeoutMs ?? 5000) });
    if (res.status >= 500) throw Object.assign(new Error(`HTTP ${res.status}`), { breakerOnly: true, res });
    onSuccess(port, s);
    return res;
  } catch (e) {
    onFailure(port, s, now(), threshold);
    if ((e as { breakerOnly?: boolean }).breakerOnly) return (e as unknown as { res: Response }).res; // a 5xx still reaches the caller's own handling
    throw e;
  }
}

function onSuccess(port: MarketplacePort, s: PortState): void {
  if (s.openedAt != null) log.info(JSON.stringify({ name: "marketplace_circuit_closed", port, failures: s.failures }));
  s.failures = 0;
  s.openedAt = null;
  s.probing = false;
}

function onFailure(port: MarketplacePort, s: PortState, at: number, threshold: number): void {
  s.failures++;
  s.probing = false;
  if (s.openedAt != null || s.failures >= threshold) {
    if (s.openedAt == null) {
      s.opened++;
      log.warn(JSON.stringify({ name: "marketplace_circuit_open", port, failures: s.failures }));
    }
    s.openedAt = at;
  }
}
