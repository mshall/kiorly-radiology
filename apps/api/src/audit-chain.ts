import { auditChain } from "@kiorex/engines";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { verifyAuditChain } from "./db.ts";
import type { Db, Tx } from "./db.ts";

/**
 * E48 on the shared engine: sealing and verification are @kiorex/engines `auditChain` (sealAudit, verifyAudit). This file is only the storage adapter for the
 * audit_log and audit_chain_seals tables and the permission gate. A seal covers rows older than the margin (default 5 minutes), so a transaction still in flight is never sealed.
 * Before sealing, the per-row hash chain written by audit() is checked too: a broken chain is never sealed.
 */
export const DEFAULT_SEAL_MARGIN_MS = 300_000;
type Row = { id: string; org_id: string; actor: string; action: string; entity: string; entity_id: string; detail: unknown; at: Date };

export class PgAuditStore implements auditChain.AuditStore {
  private readonly c: Tx; private readonly by: string;
  constructor(c: Tx, sealedBy: string) { this.c = c; this.by = sealedBy; }
  private seal = (r: Record<string, unknown>): auditChain.Checkpoint => ({ seq: Number(r.seq), upToAt: r.up_to_at as Date, upToId: r.up_to_id as string, rowCount: Number(r.row_count), chainHash: r.chain_hash as string, prevChainHash: r.prev_chain_hash as string });
  async checkpoints(orgId: string) { return (await this.c.query("select * from audit_chain_seals where org_id=$1 order by seq", [orgId])).rows.map(this.seal); }
  async latestCheckpoint(orgId: string) { const r = (await this.c.query("select * from audit_chain_seals where org_id=$1 order by seq desc limit 1", [orgId])).rows[0]; return r ? this.seal(r) : null; }
  async *rows(orgId: string, after: auditChain.Cursor | null, upTo: auditChain.Cursor | null): AsyncIterable<auditChain.ChainRow> {
    const rs = (await this.c.query<Row>("select id::text, org_id, actor, action, entity, entity_id, detail, at from audit_log where org_id=$1 and ($2::timestamptz is null or (at, id) > ($2::timestamptz, $3::bigint)) and ($4::timestamptz is null or (at, id) <= ($4::timestamptz, $5::bigint)) order by at, id",
      [orgId, after?.at ?? null, after?.id ?? null, upTo?.at ?? null, upTo?.id ?? null])).rows;
    for (const r of rs) yield { id: r.id, orgId: r.org_id, actorId: r.actor, action: r.action, entityType: r.entity, entityId: r.entity_id, meta: r.detail, at: r.at };
  }
  async insertCheckpoint(orgId: string, cp: auditChain.Checkpoint) {
    const r = await this.c.query("insert into audit_chain_seals(org_id,seq,up_to_at,up_to_id,row_count,chain_hash,prev_chain_hash,sealed_by) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict (org_id, seq) do nothing", [orgId, cp.seq, cp.upToAt, cp.upToId, cp.rowCount, cp.chainHash, cp.prevChainHash, this.by]);
    return r.rowCount ? ("CREATED" as const) : ("CONFLICT" as const);
  }
}

export interface ChainReport extends Awaited<ReturnType<typeof auditChain.verifyAudit>> { rowChainOk: boolean; ok: boolean }
export async function verifyChain(c: Tx, orgId: string): Promise<ChainReport> {
  const sealed = await auditChain.verifyAudit(new PgAuditStore(c, "-"), orgId);
  const rowChainOk = await verifyAuditChain(c, orgId);
  return { ...sealed, rowChainOk, ok: sealed.ok && rowChainOk };
}
export async function sealChain(c: Tx, orgId: string, by: string, marginMs: number) {
  const store = new PgAuditStore(c, by);
  const before = await verifyChain(c, orgId);
  if (!before.ok) throw new DomainError("AUDIT_CHAIN_BROKEN", `the audit chain does not verify (${before.failures[0]?.reason ?? "ROW_CHAIN"}); not sealing`);
  return auditChain.sealAudit(store, orgId, { marginMs });
}

export function auditChainApi(db: Db, opts: { sealMarginMs?: number } = {}) {
  const margin = opts.sealMarginMs ?? DEFAULT_SEAL_MARGIN_MS;
  async function auditChainVerify(p: Principal) { requirePermission(p, "radiology.audit.verify"); return db.tenant(p.orgId, (c) => verifyChain(c, p.orgId)); }
  async function auditChainSeal(p: Principal) { requirePermission(p, "radiology.audit.verify"); return db.tenant(p.orgId, (c) => sealChain(c, p.orgId, p.userId, margin)); }
  /** Scheduled verify-and-seal for every organisation with audit entries; a chain that does not verify is reported by organisation id and never sealed. Wired in main.ts only when RM_AUDIT_SEAL_MINUTES is set. */
  async function auditSealTick(): Promise<{ sealed: number; verified: number; broken: string[] }> {
    const orgs = (await db.system(async (c) => (await c.query("select distinct org_id from audit_log")).rows)).map((r) => r.org_id as string);
    const out = { sealed: 0, verified: 0, broken: [] as string[] };
    for (const orgId of orgs) {
      if (!(await db.system((c) => verifyChain(c, orgId))).ok) { out.broken.push(orgId); continue; }
      out.verified++;
      const r = await db.system((c) => sealChain(c, orgId, "system:scheduled-seal", margin)); if (r.sealed) out.sealed++;
    }
    return out;
  }
  return { auditChainVerify, auditChainSeal, auditSealTick };
}
