import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { auditEntryHash } from "./db.ts";
import type { Db, Tx } from "./db.ts";

/**
 * E48 Audit and Compliance: tamper-evident audit chain, sealed with checkpoints and verified on demand or on a schedule.
 *
 * The audit table is already append-only (trigger) and hash-chained. That alone cannot tell an owner-level rewrite from the original when the chain is re-hashed
 * consistently from the edit onwards. A checkpoint pins (last entry id, its hash, the entry count) in a second append-only table; verification checks the chain
 * AND that every checkpoint still matches the chain. Sealing runs under the same per-organisation advisory lock as audit writes, so no entry can be half-written
 * while a checkpoint is taken (no margin, no false alarm). Sealing refuses to anchor a chain that does not verify.
 */
export interface ChainProblem { atId: number | null; code: "LINK_BROKEN" | "HASH_MISMATCH" | "CHECKPOINT_ENTRY_MISSING" | "CHECKPOINT_HASH_CHANGED" | "CHECKPOINT_COUNT_CHANGED"; detail: string }
export interface ChainReport { ok: boolean; entries: number; checkpoints: number; lastCheckpointId: number | null; unsealedEntries: number; problems: ChainProblem[] }

/** Walks the chain from a given anchor (id and hash; GENESIS for the start). Returns the problems and the last entry seen. */
function walk(rows: { id: string; prev_hash: string; hash: string; actor: string; action: string; entity: string; entity_id: string; detail: unknown; at: Date }[], orgId: string, from: { hash: string }): { problems: ChainProblem[]; last: { id: number; hash: string } | null } {
  const problems: ChainProblem[] = []; let prev = from.hash; let last: { id: number; hash: string } | null = null;
  for (const r of rows) {
    if (r.prev_hash !== prev) problems.push({ atId: Number(r.id), code: "LINK_BROKEN", detail: "an entry does not point at the previous entry (deleted, inserted or reordered)" });
    else if (r.hash !== auditEntryHash(prev, orgId, r)) problems.push({ atId: Number(r.id), code: "HASH_MISMATCH", detail: "an entry's content no longer matches its hash (edited)" });
    prev = r.hash; last = { id: Number(r.id), hash: r.hash };
    if (problems.length >= 20) break;
  }
  return { problems, last };
}

export async function verifyChain(c: Tx, orgId: string): Promise<ChainReport> {
  const rows = (await c.query("select * from audit_log where org_id=$1 order by id", [orgId])).rows;
  const { problems } = walk(rows, orgId, { hash: "GENESIS" });
  const cps = (await c.query("select * from audit_chain_checkpoints where org_id=$1 order by upto_id", [orgId])).rows;
  const byId = new Map<number, { hash: string; index: number }>(); rows.forEach((r, index) => byId.set(Number(r.id), { hash: r.hash as string, index }));
  for (const cp of cps) {
    const e = byId.get(Number(cp.upto_id));
    if (!e) problems.push({ atId: Number(cp.upto_id), code: "CHECKPOINT_ENTRY_MISSING", detail: "the entry a checkpoint anchors is gone" });
    else {
      if (e.hash !== cp.upto_hash) problems.push({ atId: Number(cp.upto_id), code: "CHECKPOINT_HASH_CHANGED", detail: "the anchored entry was rewritten after it was sealed" });
      if (e.index + 1 !== Number(cp.entry_count)) problems.push({ atId: Number(cp.upto_id), code: "CHECKPOINT_COUNT_CHANGED", detail: `${cp.entry_count} entries were sealed, ${e.index + 1} are there now` });
    }
  }
  const lastCp = cps.length ? Number(cps[cps.length - 1]!.upto_id) : null;
  return { ok: problems.length === 0, entries: rows.length, checkpoints: cps.length, lastCheckpointId: lastCp, unsealedEntries: rows.filter((r) => lastCp === null || Number(r.id) > lastCp).length, problems };
}

/** Seals the chain of one organisation inside the caller's transaction. Idempotent: nothing new since the last checkpoint answers with that checkpoint. */
export async function sealChain(c: Tx, orgId: string, by: string): Promise<{ sealed: boolean; checkpointId: number | null; uptoId: number | null; entryCount: number }> {
  await c.query("select pg_advisory_xact_lock(hashtext($1))", [`audit:${orgId}`]);
  const prev = (await c.query("select * from audit_chain_checkpoints where org_id=$1 order by upto_id desc limit 1", [orgId])).rows[0];
  const newer = (await c.query("select * from audit_log where org_id=$1 and id > $2 order by id", [orgId, prev?.upto_id ?? 0])).rows;
  if (!newer.length) return { sealed: false, checkpointId: prev ? Number(prev.id) : null, uptoId: prev ? Number(prev.upto_id) : null, entryCount: prev ? Number(prev.entry_count) : 0 };
  const whole = await verifyChain(c, orgId); // the full walk, so a rewrite of old entries is caught before it is anchored
  if (!whole.ok) throw new DomainError("AUDIT_CHAIN_BROKEN", `the audit chain does not verify (${whole.problems[0]!.code} at entry ${whole.problems[0]!.atId}); not sealing`);
  const last = newer[newer.length - 1]!;
  const count = Number((await c.query("select count(*) n from audit_log where org_id=$1 and id <= $2", [orgId, last.id])).rows[0].n);
  const r = await c.query("insert into audit_chain_checkpoints(org_id,upto_id,upto_hash,entry_count,sealed_by) values($1,$2,$3,$4,$5) returning id", [orgId, last.id, last.hash, count, by]);
  return { sealed: true, checkpointId: Number(r.rows[0].id), uptoId: Number(last.id), entryCount: count };
}

export function auditChainApi(db: Db) {
  async function auditChainVerify(p: Principal): Promise<ChainReport> {
    requirePermission(p, "radiology.audit.verify");
    return db.tenant(p.orgId, (c) => verifyChain(c, p.orgId));
  }
  async function auditChainSeal(p: Principal) {
    requirePermission(p, "radiology.audit.verify");
    return db.tenant(p.orgId, (c) => sealChain(c, p.orgId, p.userId));
  }
  /** Scheduled verify-and-seal for every organisation that has audit entries. A chain that does not verify (including one whose sealed past was rewritten) is reported by organisation id and never sealed. Wired in main.ts only when RM_AUDIT_SEAL_MINUTES is set. */
  async function auditSealTick(): Promise<{ sealed: number; verified: number; broken: string[] }> {
    const orgs = await db.system(async (c) => (await c.query("select distinct org_id from audit_log")).rows.map((r) => r.org_id as string));
    const out = { sealed: 0, verified: 0, broken: [] as string[] };
    for (const orgId of orgs) {
      const report = await db.system((c) => verifyChain(c, orgId));
      if (!report.ok) { out.broken.push(orgId); continue; }
      out.verified++;
      try { const r = await db.system((c) => sealChain(c, orgId, "system:scheduled-seal")); if (r.sealed) out.sealed++; }
      catch (e) { if ((e as { code?: string }).code === "AUDIT_CHAIN_BROKEN") out.broken.push(orgId); else throw e; }
    }
    return out;
  }
  return { auditChainVerify, auditChainSeal, auditSealTick };
}
