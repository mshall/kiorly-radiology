import { EncryptedBlobSecretStore } from "@kiorly/radiology-adapters";
import type { BlobStorage, SecretStore } from "@kiorly/radiology-adapters";
import type { Db } from "./db.ts";

/** Postgres storage for encrypted secret blobs (table `secret_blobs`, row level security by tenant). Ciphertext only. */
export class PgBlobStorage implements BlobStorage {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }
  async get(orgId: string, name: string) { return this.db.tenant(orgId, async (c) => (await c.query("select blob from secret_blobs where org_id=$1 and name=$2", [orgId, name])).rows[0]?.blob ?? null); }
  async put(orgId: string, name: string, blob: Buffer) { await this.db.tenant(orgId, (c) => c.query("insert into secret_blobs(org_id,name,blob) values($1,$2,$3) on conflict (org_id,name) do update set blob=excluded.blob, updated_at=now()", [orgId, name, blob])); }
  async delete(orgId: string, name: string) { await this.db.tenant(orgId, (c) => c.query("delete from secret_blobs where org_id=$1 and name=$2", [orgId, name])); }
  async list(orgId: string) { return this.db.tenant(orgId, async (c) => (await c.query("select name from secret_blobs where org_id=$1 order by name", [orgId])).rows.map((r) => r.name as string)); }
}
export const pgSecretStore = (db: Db, base64Key: string | undefined, env: NodeJS.ProcessEnv = process.env): SecretStore => new EncryptedBlobSecretStore(base64Key, new PgBlobStorage(db), env);
