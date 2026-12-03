import pg from "pg";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DomainError, canonicalJson } from "@kiorly/vertical-framework";

export type Tx = pg.PoolClient;

/**
 * Database access. `tenant()` runs in a transaction as the non-owner role `kd_app` with `app.org_id` set, so row level security
 * isolates tenants even if a query forgets a WHERE clause. `system()` is for provisioning and background workers (owner role).
 */
export class Db {
  readonly pool: pg.Pool;
  constructor(url: string) { this.pool = new pg.Pool({ connectionString: url, max: 10 }); this.pool.on("error", () => undefined); /* idle client lost (database restart): the pool replaces it */ }

  async migrate(dir = join(import.meta.dirname, "..", "migrations")): Promise<void> {
    await this.pool.query("create table if not exists schema_migrations(name text primary key, applied_at timestamptz default now())");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
      if ((await this.pool.query("select 1 from schema_migrations where name=$1", [f])).rowCount) continue;
      const c = await this.pool.connect();
      try { await c.query("begin"); await c.query(readFileSync(join(dir, f), "utf8")); await c.query("insert into schema_migrations(name) values($1)", [f]); await c.query("commit"); }
      catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
    }
  }

  /** Readiness: the database answers and every migration file shipped in this image is applied (a half-migrated database is not ready). */
  async readiness(dir = join(import.meta.dirname, "..", "migrations")): Promise<{ ready: boolean; pending: number }> {
    try {
      const files = readdirSync(dir).filter((x) => x.endsWith(".sql"));
      const applied = new Set((await this.pool.query("select name from schema_migrations")).rows.map((r) => r.name as string));
      const pending = files.filter((f) => !applied.has(f)).length;
      return { ready: pending === 0, pending };
    } catch { return { ready: false, pending: -1 }; }
  }

  async tenant<T>(orgId: string, fn: (c: Tx) => Promise<T>): Promise<T> {
    if (!orgId) throw new DomainError("TENANT_REQUIRED", "no tenant context");
    const c = await this.pool.connect();
    try {
      await c.query("begin"); await c.query("set local role kd_app"); await c.query("select set_config('app.org_id', $1, true)", [orgId]);
      const r = await fn(c); await c.query("commit"); return r;
    } catch (e) { await c.query("rollback").catch(() => undefined); throw mapPgError(e); } finally { c.release(); }
  }

  async system<T>(fn: (c: Tx) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query("begin"); const r = await fn(c); await c.query("commit"); return r; }
    catch (e) { await c.query("rollback").catch(() => undefined); throw mapPgError(e); } finally { c.release(); }
  }
  async close(): Promise<void> { await this.pool.end(); }
}

function mapPgError(e: unknown): unknown {
  const code = (e as { code?: string })?.code ?? "";
  if (code === "23P01") return new DomainError("SLOT_UNAVAILABLE", "already booked (database exclusion constraint)");
  if (code === "40P01" || code === "40001") return new DomainError("CONFLICT_RETRY", "the request collided with another one; send it again");
  if (code === "23505") return new DomainError("DUPLICATE", "already exists");
  if (code === "23502" || code === "23503" || code === "23514") return new DomainError("BAD_REQUEST", "a required value is missing or refers to something that does not exist");
  if (code.startsWith("22")) return new DomainError("BAD_REQUEST", "a value has an invalid format");
  return e;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Append-only, hash-chained audit entry (the table also rejects update and delete in the database). Detail carries ids only, never PHI. */
export async function audit(c: Tx, orgId: string, actor: string, action: string, entity: string, entityId: string, detail: Record<string, unknown> = {}): Promise<void> {
  await c.query("select pg_advisory_xact_lock(hashtext($1))", [`audit:${orgId}`]);
  const last = await c.query("select hash from audit_log where org_id=$1 order by id desc limit 1", [orgId]);
  const prev = (last.rows[0]?.hash as string | undefined) ?? "GENESIS";
  const at = new Date().toISOString();
  const hash = sha(`${prev}|${orgId}|${actor}|${action}|${entity}|${entityId}|${canonicalJson(detail)}|${at}`);
  await c.query("insert into audit_log(org_id,actor,action,entity,entity_id,detail,at,prev_hash,hash) values($1,$2,$3,$4,$5,$6,$7,$8,$9)", [orgId, actor, action, entity, entityId, JSON.stringify(detail), at, prev, hash]);
}

/** The hash of one audit entry given the previous hash. The single definition used by writing, verifying and sealing. */
export function auditEntryHash(prev: string, orgId: string, r: { actor: string; action: string; entity: string; entity_id: string; detail: unknown; at: Date }): string {
  return sha(`${prev}|${orgId}|${r.actor}|${r.action}|${r.entity}|${r.entity_id}|${canonicalJson(r.detail as Record<string, unknown>)}|${r.at.toISOString()}`);
}

export async function verifyAuditChain(c: Tx, orgId: string): Promise<boolean> {
  let prev = "GENESIS";
  for (const r of (await c.query("select * from audit_log where org_id=$1 order by id", [orgId])).rows) {
    if (r.prev_hash !== prev || r.hash !== auditEntryHash(prev, orgId, r)) return false;
    prev = r.hash;
  }
  return true;
}
