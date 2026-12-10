import pg from "pg";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DomainError, applyEvent, canonicalJson } from "@kiorly/radiology-domain";
import type { MachineDef, Tracked, HistoryEntry } from "@kiorly/radiology-domain";

export type Tx = pg.PoolClient;

/**
 * Database access. `tenant()` runs in a transaction as the non-owner role `rm_app` with `app.org_id` set, so
 * row level security isolates tenants even if a query forgets a WHERE clause. `system()` is for provisioning,
 * public reference lookup and background workers; callers of it must scope their own access.
 */
export class Db {
  readonly pool: pg.Pool;
  constructor(url: string) { this.pool = new pg.Pool({ connectionString: url, max: 10 }); this.pool.on("error", () => undefined); this.pool.on("connect", (c) => c.on("error", () => undefined)); /* a connection killed while checked out: the query rejects, the process stays up */ /* idle client lost (e.g. database restart): the pool replaces it */ }

  async migrate(dir = join(import.meta.dirname, "..", "migrations")): Promise<void> {
    await this.pool.query("create table if not exists schema_migrations(name text primary key, applied_at timestamptz default now())");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
      const done = await this.pool.query("select 1 from schema_migrations where name=$1", [f]);
      if (done.rowCount) continue;
      const c = await this.pool.connect();
      try { await c.query("begin"); await c.query(readFileSync(join(dir, f), "utf8")); await c.query("insert into schema_migrations(name) values($1)", [f]); await c.query("commit"); }
      catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
    }
  }

  /** `snapshot` reads every statement of `fn` as of one moment (repeatable read), for totals built from several queries. */
  async tenant<T>(orgId: string, fn: (c: Tx) => Promise<T>, opts: { snapshot?: boolean } = {}): Promise<T> {
    if (!orgId) throw new DomainError("TENANT_REQUIRED", "no tenant context");
    const c = await this.pool.connect();
    try {
      await c.query(opts.snapshot ? "begin isolation level repeatable read" : "begin"); await c.query("set local role rm_app"); await c.query("select set_config('app.org_id', $1, true)", [orgId]);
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
  const code = (e as { code?: string })?.code;
  if (code === "23P01") return new DomainError("SLOT_UNAVAILABLE", "equipment slot already taken");
  if (code === "RM001") return new DomainError("EXAM_PATIENT_MISMATCH", "an exam must belong to the same patient as its booking");
  if (code === "RM002") return new DomainError("STUDY_ASSOCIATION_MISMATCH", "a study cannot be associated with a different exam or accession");
  if (code === "40P01" || code === "40001") return new DomainError("CONFLICT_RETRY", "the request collided with another one; send it again");
  if (code === "23505") return new DomainError("DUPLICATE", (e as Error).message);
  // malformed input that reached the database (missing column, wrong type, broken reference, check violation) is the caller's error, not a server fault
  if (typeof code === "string" && (code.startsWith("22") || code === "23502" || code === "23503" || code === "23514")) return new DomainError("INVALID_INPUT", "the request is missing a field or has a field of the wrong type");
  return e;
}

export interface Row { state: string; state_version: number; applied_keys: string[]; history: HistoryEntry<string>[]; id: string }

export function toTracked<S extends string>(machine: string, r: Row): Tracked<S> {
  return { id: r.id, machine, state: r.state as S, version: r.state_version, appliedKeys: r.applied_keys, history: r.history as HistoryEntry<S>[] };
}

/** Locks the row, applies the machine event (idempotent, version-checked) and persists. Returns the new tracked state. */
export async function transitionRow<S extends string, E extends string>(
  c: Tx, table: "bookings" | "exams" | "payments", def: MachineDef<S, E>, id: string, event: E,
  o: { key: string; actor: string; at: string; expectedVersion?: number },
): Promise<{ tracked: Tracked<S>; replayed: boolean; row: Record<string, unknown> }> {
  const r = await c.query(`select * from ${table} where id=$1 for update`, [id]);
  if (!r.rowCount) throw new DomainError("NOT_FOUND", `${table} ${id}`);
  const row = r.rows[0] as Row & Record<string, unknown>;
  const res = applyEvent(def, toTracked<S>(def.name, row), event, o);
  if (!res.replayed) await c.query(`update ${table} set state=$2, state_version=$3, applied_keys=$4, history=$5 where id=$1`, [id, res.entity.state, res.entity.version, JSON.stringify(res.entity.appliedKeys), JSON.stringify(res.entity.history)]);
  return { tracked: res.entity, replayed: res.replayed, row: { ...row, state: res.entity.state } };
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Append-only, hash-chained audit entry (the table also rejects update and delete in the database). */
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
  const rows = (await c.query("select * from audit_log where org_id=$1 order by id", [orgId])).rows;
  let prev = "GENESIS";
  for (const r of rows) {
    if (r.prev_hash !== prev || r.hash !== auditEntryHash(prev, orgId, r)) return false;
    prev = r.hash;
  }
  return true;
}
