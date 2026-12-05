import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

export interface Envelope { id: string; connector: string; deviceId: string; payload: string; contentHash: string; enqueuedAt: string }
interface Entry { env: Envelope; attempts: number; nextAt: number; state: "PENDING" | "ACKED" | "DEAD"; lastError?: string }

const MAX_ATTEMPTS = 8;
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Encrypted, append-only, file-backed store-and-forward queue. Every record is AES-256-GCM encrypted at rest.
 * State changes are appended as new records, so a crash or restart replays the log and resumes exactly where it stopped.
 * Duplicate suppression: same message id, or same device and content hash, is accepted once.
 */
export class EncryptedQueue {
  private readonly key: Buffer;
  private readonly file: string;
  private entries = new Map<string, Entry>();
  private hashes = new Set<string>();

  constructor(file: string, key: Buffer) {
    if (key.length !== 32) throw new Error("queue key must be 32 bytes (AES-256)");
    this.file = file; this.key = key;
    if (existsSync(file)) this.replay(); else writeFileSync(file, "");
  }
  private seal(obj: unknown): string { const iv = randomBytes(12); const c = createCipheriv("aes-256-gcm", this.key, iv); const ct = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]); return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64"); }
  private open(line: string): any {
    const b = Buffer.from(line, "base64");
    // authTagLength: 16 rejects a truncated record that would otherwise accept a short tag (semgrep gcm-no-tag-length).
    if (b.length < 12 + 16 + 1) throw new Error("truncated queue record");
    const d = createDecipheriv("aes-256-gcm", this.key, b.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
  }
  private append(rec: unknown) { appendFileSync(this.file, this.seal(rec) + "\n"); }
  private replay() {
    for (const line of readFileSync(this.file, "utf8").split("\n").filter(Boolean)) {
      const r = this.open(line); // throws on a wrong key or a tampered record: never silently ignored
      if (r.t === "enq") { this.entries.set(r.env.id, { env: r.env, attempts: 0, nextAt: 0, state: "PENDING" }); this.hashes.add(`${r.env.deviceId}:${r.env.contentHash}`); }
      else { const e = this.entries.get(r.id); if (e) { e.state = r.state; e.attempts = r.attempts; e.nextAt = r.nextAt; e.lastError = r.lastError; } }
    }
  }
  /** Returns false when it is a duplicate (already accepted). */
  enqueue(env: Omit<Envelope, "contentHash" | "enqueuedAt">, now: number): boolean {
    const contentHash = sha(env.payload);
    if (this.entries.has(env.id) || this.hashes.has(`${env.deviceId}:${contentHash}`)) return false;
    const full: Envelope = { ...env, contentHash, enqueuedAt: new Date(now).toISOString() };
    this.append({ t: "enq", env: full }); this.entries.set(full.id, { env: full, attempts: 0, nextAt: 0, state: "PENDING" }); this.hashes.add(`${full.deviceId}:${contentHash}`);
    return true;
  }
  /** Due messages in arrival order. A device whose oldest pending message is still backing off is blocked, so per-device order holds. */
  due(now: number): Envelope[] {
    const pending = [...this.entries.values()].filter((e) => e.state === "PENDING").sort((a, b) => a.env.enqueuedAt.localeCompare(b.env.enqueuedAt) || a.env.id.localeCompare(b.env.id));
    const blocked = new Set<string>(); const out: Envelope[] = [];
    for (const e of pending) { if (blocked.has(e.env.deviceId)) continue; if (e.nextAt > now) { blocked.add(e.env.deviceId); continue; } out.push(e.env); }
    return out;
  }
  private mark(id: string, e: Entry) { this.append({ t: "st", id, state: e.state, attempts: e.attempts, nextAt: e.nextAt, lastError: e.lastError }); }
  ack(id: string) { const e = this.entries.get(id)!; e.state = "ACKED"; this.mark(id, e); }
  nack(id: string, now: number, error: string) {
    const e = this.entries.get(id)!; e.attempts++; e.lastError = error.slice(0, 200);
    if (e.attempts >= MAX_ATTEMPTS) e.state = "DEAD"; else e.nextAt = now + Math.min(2 ** e.attempts * 1000, 900_000);
    this.mark(id, e);
  }
  stats() { const s = { pending: 0, acked: 0, dead: 0 }; for (const e of this.entries.values()) s[e.state === "PENDING" ? "pending" : e.state === "ACKED" ? "acked" : "dead"]++; return s; }
  /** Reconciliation: ids the cloud confirms having versus what this gateway acked or still holds. */
  reconcile(cloudIds: Set<string>): { missingInCloud: string[]; unknownToGateway: string[] } {
    const missing = [...this.entries.values()].filter((e) => e.state === "ACKED" && !cloudIds.has(e.env.id)).map((e) => e.env.id);
    return { missingInCloud: missing, unknownToGateway: [...cloudIds].filter((id) => !this.entries.has(id)) };
  }
  /** Re-queue messages the cloud lacks (acked in error, e.g. cloud restored from backup). */
  requeue(ids: string[]) { for (const id of ids) { const e = this.entries.get(id); if (e) { e.state = "PENDING"; e.attempts = 0; e.nextAt = 0; this.mark(id, e); } } }
  rawFileContains(text: string): boolean { return readFileSync(this.file, "utf8").includes(text); }
}
