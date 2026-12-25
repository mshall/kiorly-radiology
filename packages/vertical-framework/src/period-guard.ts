/**
 * D-FIN-PERIOD-CLOSE-1 (U8): the optional posting guard for SQL products (Radiology, Dental).
 * Additive: when no guard is passed, postLedger behaves exactly as before.
 * The product wires this port to the accounting period engine (assertPostingAllowed); the framework holds no rules.
 */
export interface PeriodGuardInput {
  orgId: string; postingKey: string; kind: string; sourceType: string; sourceId: string;
  amountMinor: number; currency: string; occurredAt?: string;
}
export interface PeriodGuardDecision { allowed: boolean; code?: string; reason?: string }
export interface PeriodGuardPort {
  assertPostingAllowed(input: PeriodGuardInput): Promise<PeriodGuardDecision> | PeriodGuardDecision;
}
export class PeriodPostingRefusedError extends Error {
  readonly code: string;
  constructor(code: string) { super(`posting refused: ${code}`); this.name = 'PeriodPostingRefusedError'; this.code = code; }
}
