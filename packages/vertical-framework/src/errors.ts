/** Domain error with a stable machine-readable code (KVF 1.2). Verticals may use it or their own; HTTP layers map codes to statuses. */
export class DomainError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = "DomainError"; this.code = code; }
}
