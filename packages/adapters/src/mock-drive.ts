import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import type { DriveEndpoints } from "./gdrive.ts";

/**
 * Mock Google Drive + OAuth server for tests and the DRIVE test mode. Implements the subset the client uses with the documented
 * resumable-upload protocol (308 + Range, status query, Content-Range alignment) and scriptable faults. It proves our client's protocol
 * handling, not Google's behaviour.
 */
export interface MockDriveFile { id: string; name: string; parents: string[]; appProperties: Record<string, string>; bytes: Buffer; mimeType?: string }
export interface MockFault { /** e.g. "chunk", "init", "token", "list", "folder" */ on: string; status: number; times: number; body?: unknown; headers?: Record<string, string>; /** close the socket without answering */ drop?: boolean; /** apply the chunk then fail (lost response) */ afterApply?: boolean }

export class MockDrive {
  readonly files = new Map<string, MockDriveFile>(); readonly folders = new Map<string, string>();
  readonly sessions = new Map<string, { name: string; parents: string[]; appProperties: Record<string, string>; total: number; mimeType: string; received: Buffer }>();
  readonly codes = new Map<string, { challenge: string; scope: string }>();
  readonly refreshTokens = new Set<string>(); readonly accessTokens = new Map<string, number>(); readonly revoked = new Set<string>();
  faults: MockFault[] = []; requests: { method: string; path: string; auth?: string }[] = [];
  grantScope = "https://www.googleapis.com/auth/drive.file"; accessTtlSeconds = 3600; storageFull = false; clientId = "mock-client"; clientSecret = "mock-secret";
  private server!: Server; base = "";

  async start(): Promise<DriveEndpoints> {
    this.server = createServer((req, res) => { void this.handle(req, res); });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.base = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
    return { authUrl: `${this.base}/auth`, tokenUrl: `${this.base}/token`, revokeUrl: `${this.base}/revoke`, apiBase: `${this.base}/drive/v3`, uploadBase: `${this.base}/upload/drive/v3` };
  }
  async stop() { this.server.closeAllConnections(); await new Promise<void>((r) => this.server.close(() => r())); }
  fail(on: string, status: number, times = 1, extra: Partial<MockFault> = {}) { this.faults.push({ on, status, times, ...extra }); }
  /** Simulates the user approving consent in the browser: returns the `code` Google would redirect with. */
  issueCode(challenge: string, scope = this.grantScope): string { const code = "code-" + randomUUID(); this.codes.set(code, { challenge, scope }); return code; }
  expireAccessTokens() { this.accessTokens.clear(); }
  revokeAtGoogle() { this.refreshTokens.clear(); this.accessTokens.clear(); }
  fileBytesByName(name: string) { return [...this.files.values()].find((f) => f.name === name)?.bytes; }

  private fault(on: string): MockFault | undefined { const f = this.faults.find((x) => x.on === on && x.times > 0); if (f) f.times--; return f; }
  private send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(body === undefined ? "" : JSON.stringify(body)); }
  private authed(req: IncomingMessage): boolean { const t = req.headers.authorization?.replace(/^Bearer /, ""); const exp = t ? this.accessTokens.get(t) : undefined; return !!exp && exp > Date.now(); }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer); const body = Buffer.concat(chunks);
    const url = new URL(req.url ?? "/", this.base); this.requests.push({ method: req.method ?? "", path: url.pathname + (url.searchParams.get("uploadType") ? "?resumable" : ""), auth: req.headers.authorization });
    const p = url.pathname;
    if (p === "/auth" && req.method === "GET") {
      // dev-only auto consent: behaves like a user who clicks Allow. Verifies the request shape Google would verify.
      const q = url.searchParams; if (q.get("client_id") !== this.clientId || q.get("code_challenge_method") !== "S256" || !q.get("code_challenge") || !q.get("state") || !q.get("redirect_uri")) return this.send(res, 400, { error: "invalid_request" });
      const code = this.issueCode(q.get("code_challenge")!, this.grantScope);
      res.writeHead(302, { location: `${q.get("redirect_uri")}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(q.get("state")!)}` }); return void res.end();
    }
    if (p === "/token") return this.token(body, res);
    if (p === "/revoke") { const t = new URLSearchParams(body.toString()).get("token") ?? ""; this.revoked.add(t); this.refreshTokens.delete(t); return this.send(res, 200, {}); }
    if (!this.authed(req)) return this.send(res, 401, { error: { code: 401, message: "Invalid Credentials", errors: [{ reason: "authError" }] } });
    if (p === "/drive/v3/files" && req.method === "POST") {
      const f = this.fault("folder"); if (f) return this.answerFault(res, f);
      const j = JSON.parse(body.toString()); const id = "fld-" + randomUUID(); this.folders.set(id, j.name); return this.send(res, 200, { id });
    }
    if (p === "/drive/v3/files" && req.method === "GET") {
      const f = this.fault("list"); if (f) return this.answerFault(res, f);
      const q = url.searchParams.get("q") ?? ""; const m = /value='([^']*)'/.exec(q); const parent = /'([^']*)' in parents/.exec(q)?.[1];
      const hit = [...this.files.values()].filter((x) => x.appProperties.kxExportId === m?.[1] && (!parent || x.parents.includes(parent)));
      return this.send(res, 200, { files: hit.map((x) => ({ id: x.id })) });
    }
    if (p === "/upload/drive/v3/files" && req.method === "POST") {
      const f = this.fault("init"); if (f) return this.answerFault(res, f);
      if (this.storageFull) return this.send(res, 403, { error: { code: 403, errors: [{ reason: "storageQuotaExceeded" }] } });
      const j = JSON.parse(body.toString()); const sid = randomUUID();
      this.sessions.set(sid, { name: j.name, parents: j.parents ?? [], appProperties: j.appProperties ?? {}, total: Number(req.headers["x-upload-content-length"]), mimeType: String(req.headers["x-upload-content-type"] ?? ""), received: Buffer.alloc(0) });
      return this.send(res, 200, {}, { location: `${this.base}/upload/session/${sid}` });
    }
    const sm = /^\/upload\/session\/([^/]+)$/.exec(p);
    if (sm && req.method === "PUT") return this.chunk(sm[1]!, req, body, res);
    this.send(res, 404, { error: { code: 404 } });
  }
  private answerFault(res: ServerResponse, f: MockFault) {
    if (f.drop) { res.socket?.destroy(); return; }
    this.send(res, f.status, f.body ?? { error: { code: f.status, errors: [{ reason: "injected" }] } }, f.headers);
  }
  private chunk(sid: string, req: IncomingMessage, body: Buffer, res: ServerResponse) {
    const s = this.sessions.get(sid); if (!s) return this.send(res, 404, { error: { code: 404 } });
    const cr = String(req.headers["content-range"] ?? ""); const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(cr); const star = /^bytes \*\/(\d+)$/.exec(cr);
    if (star) return this.progress(sid, s, res);
    if (!range) return this.send(res, 400, { error: { code: 400 } });
    const start = Number(range[1]), end = Number(range[2]); const total = Number(range[3]);
    const f = this.fault("chunk");
    if (f && !f.afterApply) return this.answerFault(res, f);
    if (start !== s.received.length) return this.send(res, 400, { error: { code: 400, message: "offset mismatch" } });
    const isLast = end + 1 === total;
    if (!isLast && body.length % (256 * 1024) !== 0) return this.send(res, 400, { error: { code: 400, message: "chunk not 256 KiB aligned" } });
    s.received = Buffer.concat([s.received, body]);
    if (f && f.afterApply) { if (s.received.length >= s.total) this.finalize(sid, s); return this.answerFault(res, f); }
    return this.progress(sid, s, res);
  }
  private finalize(sid: string, s: NonNullable<ReturnType<MockDrive["sessions"]["get"]>>): string {
    const id = "file-" + randomUUID(); this.files.set(id, { id, name: s.name, parents: s.parents, appProperties: s.appProperties, bytes: s.received, mimeType: s.mimeType }); this.sessions.delete(sid); return id;
  }
  private progress(sid: string, s: NonNullable<ReturnType<MockDrive["sessions"]["get"]>>, res: ServerResponse) {
    if (s.received.length >= s.total) return this.send(res, 200, { id: this.finalize(sid, s) });
    const headers: Record<string, string> = {}; if (s.received.length > 0) headers.range = `bytes=0-${s.received.length - 1}`;
    res.writeHead(308, headers); res.end();
  }
  private token(body: Buffer, res: ServerResponse) {
    const f = this.fault("token"); if (f) return this.answerFault(res, f);
    const q = new URLSearchParams(body.toString());
    if (q.get("client_id") !== this.clientId || q.get("client_secret") !== this.clientSecret) return this.send(res, 401, { error: "invalid_client" });
    if (q.get("grant_type") === "authorization_code") {
      const c = this.codes.get(q.get("code") ?? ""); this.codes.delete(q.get("code") ?? "");
      const challenge = createHash("sha256").update(q.get("code_verifier") ?? "").digest("base64url");
      if (!c || c.challenge !== challenge) return this.send(res, 400, { error: "invalid_grant" });
      const at = "at-" + randomUUID(), rt = "rt-" + randomUUID(); this.accessTokens.set(at, Date.now() + this.accessTtlSeconds * 1000); this.refreshTokens.add(rt);
      return this.send(res, 200, { access_token: at, refresh_token: rt, expires_in: this.accessTtlSeconds, scope: c.scope, token_type: "Bearer" });
    }
    if (q.get("grant_type") === "refresh_token") {
      if (!this.refreshTokens.has(q.get("refresh_token") ?? "")) return this.send(res, 400, { error: "invalid_grant" });
      const at = "at-" + randomUUID(); this.accessTokens.set(at, Date.now() + this.accessTtlSeconds * 1000);
      return this.send(res, 200, { access_token: at, expires_in: this.accessTtlSeconds, scope: this.grantScope, token_type: "Bearer" });
    }
    this.send(res, 400, { error: "unsupported_grant_type" });
  }
}
