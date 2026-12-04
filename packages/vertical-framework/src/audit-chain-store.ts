/**
 * S24 merge (M1, audit chain): the Postgres storage adapter for the shared E48 engine (@kiorex/engines `auditChain`) and the verify-then-seal step that
 * Dental and Radiology `audit-chain.ts` each carried line for line. Structural (no dependency): the engine is passed in as a port with verifyAudit and
 * sealAudit, and this class has the engine's AuditStore shape. A broken chain is never sealed; a seal covers rows older than the margin.
 * Table contract: audit_log(id bigint, org_id, actor, action, entity, entity_id, detail, at) and audit_chain_seals(org_id, seq, up_to_at, up_to_id,
 * row_count, chain_hash, prev_chain_hash, sealed_by, unique(org_id, seq)).
 */
import { DomainError } from "./errors.ts";
import type { SqlClient } from "./inbox-store.ts";

export const DEFAULT_SEAL_MARGIN_MS = 300_000;
export interface ChainCheckpoint { seq: number; upToAt: Date; upToId: string; rowCount: number; chainHash: string; prevChainHash: string }
export interface ChainCursor { at: Date; id: string }
export interface ChainRowShape { id: string; orgId: string; actorId: string; action: string; entityType: string; entityId: string; meta: unknown; at: Date }
/** The two engine functions this adapter needs (@kiorex/engines auditChain.verifyAudit / sealAudit). */
export interface AuditChainEngine<V extends { ok: boolean; failures: { reason?: string }[] }, S> {
  verifyAudit(store: SqlAuditChainStore, orgId: string): Promise<V>;
  sealAudit(store: SqlAuditChainStore, orgId: string, o: { marginMs: number }): Promise<S>;
}

export class SqlAuditChainStore {
  private readonly c: SqlClient; private readonly by: string;
  constructor(c: SqlClient, sealedBy: string) { this.c = c; this.by = sealedBy; }
  private seal = (r: Record<string, unknown>): ChainCheckpoint => ({ seq: Number(r.seq), upToAt: r.up_to_at as Date, upToId: r.up_to_id as string, rowCount: Number(r.row_count), chainHash: r.chain_hash as string, prevChainHash: r.prev_chain_hash as string });
  async checkpoints(orgId: string) { return (await this.c.query("select * from audit_chain_seals where org_id=$1 order by seq", [orgId])).rows.map(this.seal); }
  async latestCheckpoint(orgId: string) { const r = (await this.c.query("select * from audit_chain_seals where org_id=$1 order by seq desc limit 1", [orgId])).rows[0]; return r ? this.seal(r) : null; }
  async *rows(orgId: string, after: ChainCursor | null, upTo: ChainCursor | null): AsyncIterable<ChainRowShape> {
    const rs = (await this.c.query("select id::text, org_id, actor, action, entity, entity_id, detail, at from audit_log where org_id=$1 and ($2::timestamptz is null or (at, id) > ($2::timestamptz, $3::bigint)) and ($4::timestamptz is null or (at, id) <= ($4::timestamptz, $5::bigint)) order by at, id",
      [orgId, after?.at ?? null, after?.id ?? null, upTo?.at ?? null, upTo?.id ?? null])).rows;
    for (const r of rs) yield { id: r.id, orgId: r.org_id, actorId: r.actor, action: r.action, entityType: r.entity, entityId: r.entity_id, meta: r.detail, at: r.at };
  }
  async insertCheckpoint(orgId: string, cp: ChainCheckpoint) {
    const r = await this.c.query("insert into audit_chain_seals(org_id,seq,up_to_at,up_to_id,row_count,chain_hash,prev_chain_hash,sealed_by) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict (org_id, seq) do nothing", [orgId, cp.seq, cp.upToAt, cp.upToId, cp.rowCount, cp.chainHash, cp.prevChainHash, this.by]);
    return r.rowCount ? ("CREATED" as const) : ("CONFLICT" as const);
  }
}

/** Sealed-chain verification plus the per-row hash chain the product's audit() writes (its own verifier). */
export async function verifyAuditChainWith<V extends { ok: boolean; failures: { reason?: string }[] }, S>(engine: AuditChainEngine<V, S>, rowChain: (c: SqlClient, orgId: string) => Promise<boolean>, c: SqlClient, orgId: string): Promise<V & { rowChainOk: boolean; ok: boolean }> {
  const sealed = await engine.verifyAudit(new SqlAuditChainStore(c, "-"), orgId);
  const rowChainOk = await rowChain(c, orgId);
  return { ...sealed, rowChainOk, ok: sealed.ok && rowChainOk };
}
/** Verify, then seal; a chain that does not verify throws AUDIT_CHAIN_BROKEN and is not sealed. */
export async function sealAuditChainWith<V extends { ok: boolean; failures: { reason?: string }[] }, S>(engine: AuditChainEngine<V, S>, rowChain: (c: SqlClient, orgId: string) => Promise<boolean>, c: SqlClient, orgId: string, by: string, marginMs = DEFAULT_SEAL_MARGIN_MS): Promise<S> {
  const before = await verifyAuditChainWith(engine, rowChain, c, orgId);
  if (!before.ok) throw new DomainError("AUDIT_CHAIN_BROKEN", `the audit chain does not verify (${before.failures[0]?.reason ?? "ROW_CHAIN"}); not sealing`);
  return engine.sealAudit(new SqlAuditChainStore(c, by), orgId, { marginMs });
}
