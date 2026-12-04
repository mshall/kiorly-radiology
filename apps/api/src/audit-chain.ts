import { auditChain } from "@kiorex/engines";
import { DomainError } from "@kiorly/radiology-domain";
import { DEFAULT_SEAL_MARGIN_MS, DomainError as VfError, SqlAuditChainStore, sealAuditChainWith, verifyAuditChainWith } from "@kiorly/vertical-framework";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { verifyAuditChain } from "./db.ts";
import type { Db, Tx } from "./db.ts";

/**
 * E48 on the shared engine: sealing and verification are @kiorex/engines `auditChain` (sealAudit, verifyAudit). This file is only the storage adapter for the
 * audit_log and audit_chain_seals tables and the permission gate. A seal covers rows older than the margin (default 5 minutes), so a transaction still in flight is never sealed.
 * Before sealing, the per-row hash chain written by audit() is checked too: a broken chain is never sealed.
 */
export { DEFAULT_SEAL_MARGIN_MS };
/** The audit_log / audit_chain_seals adapter is the shared KVF SqlAuditChainStore (S24 merge, same as Kiorly Dental). */
export { SqlAuditChainStore as PgAuditStore };

export interface ChainReport extends Awaited<ReturnType<typeof auditChain.verifyAudit>> { rowChainOk: boolean; ok: boolean }
export const verifyChain = (c: Tx, orgId: string): Promise<ChainReport> => verifyAuditChainWith(auditChain as never, (cc, o) => verifyAuditChain(cc as Tx, o), c, orgId) as Promise<ChainReport>;
export async function sealChain(c: Tx, orgId: string, by: string, marginMs: number) {
  try { return await sealAuditChainWith(auditChain as never, (cc, o) => verifyAuditChain(cc as Tx, o), c, orgId, by, marginMs) as Awaited<ReturnType<typeof auditChain.sealAudit>>; }
  catch (e) { if (e instanceof VfError) throw new DomainError(e.code, e.message); throw e; }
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
