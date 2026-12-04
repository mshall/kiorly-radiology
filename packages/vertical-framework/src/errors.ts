/**
 * Domain error with a stable machine-readable code (KVF 1.2). Verticals may use it or their own; HTTP layers map codes to statuses.
 * KVF 1.4: optional `details` (for example the organisations to choose from on ORG_CHOICE_REQUIRED), passed through by the HTTP layer.
 */
export class DomainError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>) { super(message); this.name = "DomainError"; this.code = code; if (details) this.details = details; }
}
