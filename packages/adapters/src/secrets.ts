import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { DomainError } from "@kiorly/radiology-domain";

/**
 * Secret store port. Configuration rows hold REFERENCES only (`secret://<name>` or `env:KX_SECRET_<NAME>`), never a value.
 * Cloud-agnostic: the production implementation is a KMS-backed store (AWS KMS/Secrets Manager on the test environment,
 * Huawei DEW/CSMS for the Egypt launch) behind this same interface; `EncryptedBlobSecretStore` is the portable default.
 * References are tenant-scoped: `secret://x` of organisation A can never resolve in organisation B.
 */
export interface SecretStore {
  resolve(orgId: string, ref: string): Promise<string>;
  /** Write-only from the API: there is no way to read a stored value back except through `resolve` inside the server. */
  put(orgId: string, name: string, value: string): Promise<string>;
  delete(orgId: string, ref: string): Promise<void>;
  list(orgId: string): Promise<string[]>;
}

export const SECRET_NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;
/** Env references are limited to a dedicated prefix so a tenant admin can never point a credential at e.g. the token-signing secret. */
export const ENV_REF = /^env:KX_SECRET_[A-Z0-9_]{1,60}$/;
export const SECRET_REF = /^secret:\/\/[a-z0-9][a-z0-9._-]{0,62}$/;
export const isSecretRef = (s: string): boolean => ENV_REF.test(s) || SECRET_REF.test(s);

export function assertSecretRef(ref: unknown, what: string): asserts ref is string {
  if (typeof ref !== "string" || !isSecretRef(ref)) throw new DomainError("SECRET_REF_INVALID", `${what} must be a secret reference (secret://name or env:KX_SECRET_NAME), never a value`);
}

export interface BlobStorage {
  get(orgId: string, name: string): Promise<Buffer | null>;
  put(orgId: string, name: string, blob: Buffer): Promise<void>;
  delete(orgId: string, name: string): Promise<void>;
  list(orgId: string): Promise<string[]>;
}

/** AES-256-GCM, 12-byte random nonce, tenant and name bound as additional authenticated data (a blob copied to another row fails to decrypt). */
export class EncryptedBlobSecretStore implements SecretStore {
  private readonly key: Buffer;
  private readonly storage: BlobStorage;
  private readonly env: NodeJS.ProcessEnv;
  constructor(base64Key: string | undefined, storage: BlobStorage, env: NodeJS.ProcessEnv = process.env) {
    const key = base64Key ? Buffer.from(base64Key, "base64") : Buffer.alloc(0);
    if (key.length !== 32) throw new DomainError("SECRET_KEY_MISSING", "RM_SECRETS_KEY must be 32 bytes, base64 encoded");
    this.key = key; this.storage = storage; this.env = env;
  }
  private aad(orgId: string, name: string) { return Buffer.from(`${orgId}|${name}`); }
  async resolve(orgId: string, ref: string): Promise<string> {
    if (ENV_REF.test(ref)) {
      const v = this.env[ref.slice(4)];
      if (!v) throw new DomainError("SECRET_NOT_FOUND", "secret reference does not resolve");
      return v;
    }
    if (!SECRET_REF.test(ref)) throw new DomainError("SECRET_REF_INVALID", "not a secret reference");
    const name = ref.slice("secret://".length);
    const blob = await this.storage.get(orgId, name);
    if (!blob) throw new DomainError("SECRET_NOT_FOUND", "secret reference does not resolve");
    try {
      // authTagLength: 16 rejects a truncated blob that would otherwise accept a short tag (semgrep gcm-no-tag-length).
      if (blob.length < 1 + 12 + 16 + 1) throw new Error("truncated");
      const d = createDecipheriv("aes-256-gcm", this.key, blob.subarray(1, 13), { authTagLength: 16 });
      d.setAAD(this.aad(orgId, name)); d.setAuthTag(blob.subarray(13, 29));
      return Buffer.concat([d.update(blob.subarray(29)), d.final()]).toString("utf8");
    } catch { throw new DomainError("SECRET_UNREADABLE", "secret could not be decrypted (wrong key or tampered)"); }
  }
  async put(orgId: string, name: string, value: string): Promise<string> {
    if (!SECRET_NAME.test(name)) throw new DomainError("SECRET_REF_INVALID", "secret name must be lower-case letters, digits, dot, dash or underscore");
    if (!value || value.length > 64 * 1024) throw new DomainError("SECRET_VALUE_INVALID", "secret value must be 1 to 65536 characters");
    const nonce = randomBytes(12); const c = createCipheriv("aes-256-gcm", this.key, nonce); c.setAAD(this.aad(orgId, name));
    const ct = Buffer.concat([c.update(value, "utf8"), c.final()]);
    // layout: version(1) | nonce(12) | tag(16) | ciphertext
    await this.storage.put(orgId, name, Buffer.concat([Buffer.from([1]), nonce, c.getAuthTag(), ct]));
    return `secret://${name}`;
  }
  async delete(orgId: string, ref: string): Promise<void> { if (SECRET_REF.test(ref)) await this.storage.delete(orgId, ref.slice("secret://".length)); }
  list(orgId: string): Promise<string[]> { return this.storage.list(orgId); }
}

export class MemoryBlobStorage implements BlobStorage {
  readonly rows = new Map<string, Buffer>();
  async get(o: string, n: string) { return this.rows.get(`${o}|${n}`) ?? null; }
  async put(o: string, n: string, b: Buffer) { this.rows.set(`${o}|${n}`, b); }
  async delete(o: string, n: string) { this.rows.delete(`${o}|${n}`); }
  async list(o: string) { return [...this.rows.keys()].filter((k) => k.startsWith(`${o}|`)).map((k) => k.slice(o.length + 1)).sort(); }
}
