import { providers } from "@kiorex/engines";

/**
 * Host glue for the shared provider layer (@kiorex/engines `providers`, ADR-100): the engine owns ports, adapters, the runtime (guards, idempotency, breaker, retry, audit) and the fixture
 * transports; this package supplies only what a product must: Postgres stores for the audit and idempotency ports, the per-organisation choice of adapter and mode, secret-reference
 * resolution, and a fetch-based HTTP transport. It contains no database driver (the product injects `tenantSql`) so it may live beside the pure packages.
 *
 * Honesty rules inherited from the engine and kept here: every result carries its provenance; a family that is not switched on for the organisation is `PROVIDER_FLAG_OFF` (never a silent
 * fallback); a real mode never falls back to the fixture; a caller that reports "done for real" passes the result through `requireReal` (throws unless LIVE).
 */
export type Sql = (text: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>;
/** Runs `fn` in a transaction scoped to one organisation (row level security). The product implements it with its own Db.tenant. */
export type TenantSql = <T>(orgId: string, fn: (sql: Sql) => Promise<T>) => Promise<T>;

export class PgProviderAudit implements providers.AuditSink {
  private readonly t: TenantSql;
  constructor(t: TenantSql) { this.t = t; }
  async record(raw: providers.AuditEvent): Promise<void> {
    const e = providers.sanitizeAudit(raw);
    await this.t(e.tenantId, (q) => q("insert into provider_audit(org_id,direction,family,adapter_id,mode,provenance,operation,outcome,error_code,http_status,attempts,duration_ms,idempotency_key,correlation_id,vendor_ref) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)",
      [e.tenantId, e.direction, e.family, e.adapterId, e.mode, e.provenance, e.operation, e.outcome, e.errorCode ?? null, e.httpStatus ?? null, e.attempts ?? null, e.durationMs ?? null, e.idempotencyKey ?? null, e.correlationId ?? null, e.vendorRef ?? null]));
  }
}

export class PgProviderIdempotency implements providers.IdempotencyStore {
  private readonly t: TenantSql;
  constructor(t: TenantSql) { this.t = t; }
  async begin(k: { tenantId: string; family: string; adapterId: string; keyHash: string }) {
    return this.t(k.tenantId, async (q) => {
      const ins = await q("insert into provider_idempotency(org_id,family,adapter_id,key_hash,state) values($1,$2,$3,$4,'IN_FLIGHT') on conflict do nothing", [k.tenantId, k.family, k.adapterId, k.keyHash]);
      if (ins.rowCount) return { isNew: true as const };
      const r = (await q("select state, vendor_ref from provider_idempotency where org_id=$1 and family=$2 and adapter_id=$3 and key_hash=$4", [k.tenantId, k.family, k.adapterId, k.keyHash])).rows[0];
      return { isNew: false as const, record: { state: r.state as providers.IdemRecord["state"], ...(r.vendor_ref ? { vendorRef: r.vendor_ref as string } : {}) } };
    });
  }
  async finish(k: { tenantId: string; family: string; adapterId: string; keyHash: string }, state: "DONE" | "FAILED", vendorRef?: string) {
    await this.t(k.tenantId, (q) => q("update provider_idempotency set state=$5, vendor_ref=$6, updated_at=now() where org_id=$1 and family=$2 and adapter_id=$3 and key_hash=$4", [k.tenantId, k.family, k.adapterId, k.keyHash, state, vendorRef ?? null]));
  }
}

/** The organisation's choice for one family. `settings` values may be secret references: "env:NAME" is read from the environment at call time (never stored, never logged). */
export interface ProviderConfig { enabled: boolean; mode: providers.Mode; adapter: string; settings: Record<string, string> }
export const MODES: readonly providers.Mode[] = ["simulated", "sandbox", "live"];

/** Validates the `providers` configuration document of an organisation: { <family>: { mode, adapter?, settings? } }. Returns the problems (empty = valid). */
export function validateProviderDocument(doc: unknown, allowedFamilies: readonly string[]): string[] {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return ["the providers document must be an object keyed by family"];
  const out: string[] = [];
  for (const [fam, v] of Object.entries(doc as Record<string, any>)) {
    if (!allowedFamilies.includes(fam)) { out.push(`${fam}: not a family this product uses (${allowedFamilies.join(", ")})`); continue; }
    if (!v || typeof v !== "object") { out.push(`${fam}: must be an object`); continue; }
    if (!MODES.includes(v.mode)) out.push(`${fam}.mode must be one of ${MODES.join(", ")}`);
    if (v.mode !== "simulated" && (typeof v.adapter !== "string" || !v.adapter)) out.push(`${fam}.adapter is required for sandbox and live`);
    for (const [k, s] of Object.entries(v.settings ?? {})) if (typeof s !== "string" || (!/^env:[A-Z][A-Z0-9_]{1,60}$/.test(s) && /(secret|token|password|key|json|credentials)$/i.test(k))) out.push(`${fam}.settings.${k}: secrets must be "env:NAME" references, never values`);
  }
  return out;
}

export class ProviderFlagOff extends Error { readonly code = "PROVIDER_FLAG_OFF"; constructor(family: string) { super(`provider family ${family} is not switched on for this organisation`); } }
export class ProviderNotConfigured extends Error { readonly code = "PROVIDER_NOT_CONFIGURED"; constructor(m: string) { super(m); } }

/** fetch-based HTTP transport for sandbox and live (never used by the fixture-tested paths, which inject providers.FixtureTransport). */
export const fetchTransport: providers.HttpTransport = async (r) => {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), r.timeoutMs);
  try {
    const res = await fetch(r.url, { method: r.method, headers: r.headers, body: (r.bodyBytes ?? r.body ?? null) as BodyInit | null, signal: ctl.signal, redirect: "error" });
    const headers: Record<string, string> = {}; res.headers.forEach((v, k) => { headers[k] = v; });
    return { status: res.status, headers, body: await res.text() };
  } finally { clearTimeout(timer); }
};
const noStream: providers.StreamTransport = async () => { throw new ProviderNotConfigured("no byte-stream transport is configured (clamd, MLLP and ASTM need one at deployment)"); };
const noHttp2: providers.apns.Http2Request = async () => { throw new ProviderNotConfigured("no HTTP/2 transport is configured (APNs needs one at deployment)"); };

export interface HostOptions {
  tenantSql: TenantSql; environment: providers.Environment;
  /** Per organisation and family: the switch and the choice. null or enabled=false means OFF. */
  resolveConfig: (orgId: string, family: string) => Promise<ProviderConfig | null>;
  http?: providers.HttpTransport; stream?: providers.StreamTransport; http2?: providers.apns.Http2Request;
  env?: Record<string, string | undefined>; now?: () => number; runtime?: Partial<providers.RuntimeDeps>;
}
export interface CallCtx { orgId: string; actor?: string; correlationId?: string }

export class ProviderHost {
  readonly runtime: providers.ProviderRuntime; private readonly o: HostOptions;
  constructor(o: HostOptions) {
    this.o = o;
    this.runtime = new providers.ProviderRuntime({ audit: new PgProviderAudit(o.tenantSql), idem: new PgProviderIdempotency(o.tenantSql), ...(o.now ? { now: o.now } : {}), ...(o.runtime ?? {}) });
  }
  private resolveSecret(v: string): string { const m = /^env:([A-Z][A-Z0-9_]{1,60})$/.exec(v); if (!m) return v; const x = (this.o.env ?? process.env)[m[1]!]; if (x === undefined) throw new ProviderNotConfigured(`secret reference ${v} is not set`); return x; }

  /** The adapter for this organisation, or null when the family is OFF. Simulated mode uses the engine's deterministic fixture; sandbox and live use the named vendor adapter (never the fixture, never a fallback). */
  async adapter<P extends providers.ProviderPort>(fam: providers.FamilyDef<P>, orgId: string): Promise<{ port: P; def: providers.AdapterDef<P>; mode: providers.Mode } | null> {
    const cfg = await this.o.resolveConfig(orgId, fam.family);
    if (!cfg || !cfg.enabled) return null;
    const def = cfg.mode === "simulated" ? fam.fixture : fam.vendors[cfg.adapter];
    if (!def) throw new ProviderNotConfigured(`family ${fam.family} has no adapter "${cfg.adapter}"`);
    const values = cfg.mode === "simulated" ? {} : Object.fromEntries(Object.entries(cfg.settings).map(([k, v]) => [k, this.resolveSecret(v)]));
    const port = def.build({ mode: cfg.mode, environment: this.o.environment, values, transport: this.o.http ?? fetchTransport, stream: this.o.stream ?? noStream, http2: this.o.http2 ?? noHttp2, now: this.o.now ?? Date.now, extra: {} });
    return { port, def, mode: cfg.mode };
  }

  /** One outbound call through the shared runtime. Throws ProviderFlagOff when the family is OFF for the organisation. */
  async call<P extends providers.ProviderPort, R>(fam: providers.FamilyDef<P>, c: CallCtx, operation: string, fn: (port: P) => Promise<R>, o: { idempotencyKey?: string; readOnly?: boolean } = {}): Promise<providers.Stamped<R>> {
    const a = await this.adapter(fam, c.orgId); if (!a) throw new ProviderFlagOff(fam.family);
    const readOnly = o.readOnly ?? fam.readOnly.includes(operation);
    return this.runtime.invoke({ meta: a.def.meta, mode: a.mode, environment: this.o.environment, ctx: { tenantId: c.orgId, ...(c.correlationId ? { correlationId: c.correlationId } : {}), ...(c.actor ? { actor: c.actor } : {}) }, operation, ...(o.idempotencyKey ? { idempotencyKey: o.idempotencyKey } : {}), readOnly }, () => fn(a.port));
  }
  /** The organisation's resolved configuration for a family, or null when OFF. */
  config(family: string, orgId: string): Promise<ProviderConfig | null> { return this.o.resolveConfig(orgId, family).then((c) => (c?.enabled ? c : null)); }
  /** Is the family on for this organisation? (cheap check for callers that skip an optional step.) */
  async enabled(family: string, orgId: string): Promise<boolean> { const cfg = await this.o.resolveConfig(orgId, family); return !!cfg?.enabled; }
}
/** For a caller that is about to tell a person "this really happened" (a verified payer answer, a delivered push): only a LIVE result counts. */
export const requireReal = providers.assertLive;
