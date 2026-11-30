import { createHash, randomBytes } from "node:crypto";
import { DomainError } from "@kiorly/radiology-domain";

/**
 * Google Drive client for tenant-owned exports.
 *  - OAuth 2.0 authorization-code flow with PKCE (S256), offline access (refresh token), single-use `state`.
 *  - Least privilege: the only scope is `drive.file` (files this app creates). It cannot see or touch anything else in the tenant's Drive.
 *    Consequence: the app creates its own export folder; it cannot be pointed at an existing folder (that would need the Picker or a broader scope).
 *  - Resumable upload (https://developers.google.com/drive/api/guides/manage-uploads#resumable) with a persisted session URI and byte offset,
 *    256 KiB chunk alignment, status queries after any interruption, and `appProperties.kxExportId` so a retry after a lost response never duplicates a file.
 *  - Endpoints are injectable so tests (and the test-mode toggle) talk to a mock server and never to Google.
 * Real Google behaviour is NOT validated here (no OAuth client exists yet); see RAD_PACS_DRIVE_INTEGRATION.md.
 */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export interface DriveEndpoints { authUrl: string; tokenUrl: string; revokeUrl: string; apiBase: string; uploadBase: string }
export const GOOGLE_ENDPOINTS: DriveEndpoints = {
  authUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", revokeUrl: "https://oauth2.googleapis.com/revoke",
  apiBase: "https://www.googleapis.com/drive/v3", uploadBase: "https://www.googleapis.com/upload/drive/v3",
};
export const CHUNK_ALIGN = 256 * 1024;

export interface DriveClientOptions { clientId: string; clientSecret: string; redirectUri: string; endpoints?: DriveEndpoints; fetch?: typeof fetch; timeoutMs?: number; chunkBytes?: number }
export interface TokenSet { accessToken: string; refreshToken?: string; expiresAtMs: number; scope: string }

/** Failures are classified so the queue can decide: retry, refresh, wait, or dead-letter immediately. */
export type DriveFailure = "AUTH_EXPIRED" | "AUTH_REVOKED" | "RATE_LIMITED" | "QUOTA_EXCEEDED" | "TRANSIENT" | "SESSION_LOST" | "FORBIDDEN" | "REJECTED";
export class DriveError extends DomainError {
  readonly kind: DriveFailure; readonly retryAfterMs?: number;
  constructor(kind: DriveFailure, message: string, retryAfterMs?: number) { super(`DRIVE_${kind}`, message); this.kind = kind; this.retryAfterMs = retryAfterMs; }
  get retryable() { return this.kind === "TRANSIENT" || this.kind === "RATE_LIMITED" || this.kind === "SESSION_LOST" || this.kind === "AUTH_EXPIRED"; }
}

export const pkce = () => { const verifier = randomBytes(48).toString("base64url"); return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }; };

export interface UploadState { sessionUri?: string; offset: number }
export interface UploadInput { name: string; mimeType: string; bytes: Uint8Array; parentId: string; exportId: string }

export class GoogleDriveClient {
  private readonly o: Required<Omit<DriveClientOptions, "fetch">> & { fetch: typeof fetch };
  constructor(o: DriveClientOptions) {
    if (!o.clientId || !o.clientSecret || !o.redirectUri) throw new DomainError("DRIVE_NOT_CONFIGURED", "OAuth client id, secret and redirect URI are required");
    const chunk = o.chunkBytes ?? 8 * CHUNK_ALIGN;
    if (chunk % CHUNK_ALIGN) throw new DomainError("DRIVE_CONFIG", "chunk size must be a multiple of 256 KiB");
    this.o = { clientId: o.clientId, clientSecret: o.clientSecret, redirectUri: o.redirectUri, endpoints: o.endpoints ?? GOOGLE_ENDPOINTS, fetch: o.fetch ?? globalThis.fetch, timeoutMs: o.timeoutMs ?? 30_000, chunkBytes: chunk };
  }
  get endpoints() { return this.o.endpoints; }

  authorizationUrl(state: string, challenge: string, loginHint?: string): string {
    const u = new URL(this.o.endpoints.authUrl);
    const q: Record<string, string> = { client_id: this.o.clientId, redirect_uri: this.o.redirectUri, response_type: "code", scope: DRIVE_SCOPE, access_type: "offline", prompt: "consent", include_granted_scopes: "false", state, code_challenge: challenge, code_challenge_method: "S256" };
    if (loginHint) q.login_hint = loginHint;
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    return u.toString();
  }

  private async http(url: string, init: RequestInit): Promise<Response> {
    try { return await this.o.fetch(url, { ...init, signal: AbortSignal.timeout(this.o.timeoutMs), redirect: "manual" }); }
    catch { throw new DriveError("TRANSIENT", "Drive not reachable"); }
  }
  private classify(res: Response, body: any): DriveError {
    const reason = String(body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? body?.error ?? "");
    const ra = Number(res.headers.get("retry-after")); const retryAfterMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined;
    if (res.status === 401) return new DriveError("AUTH_EXPIRED", "access token rejected");
    if (res.status === 429) return new DriveError("RATE_LIMITED", "Drive rate limit", retryAfterMs);
    if (res.status === 403) {
      if (/storageQuotaExceeded/i.test(reason)) return new DriveError("QUOTA_EXCEEDED", "the Drive is out of storage");
      if (/rateLimitExceeded|userRateLimitExceeded|RESOURCE_EXHAUSTED/i.test(reason)) return new DriveError("RATE_LIMITED", "Drive rate limit", retryAfterMs);
      return new DriveError("FORBIDDEN", "Drive refused (permission)");
    }
    if (res.status === 404 || res.status === 410) return new DriveError("SESSION_LOST", "upload session or folder not found");
    if (res.status >= 500 || res.status === 408) return new DriveError("TRANSIENT", `Drive error ${res.status}`);
    return new DriveError("REJECTED", `Drive refused the request (${res.status})`);
  }
  private async json(res: Response): Promise<any> { const t = await res.text(); try { return t ? JSON.parse(t) : {}; } catch { return {}; } }

  // ---- OAuth ----
  private async tokenCall(form: Record<string, string>): Promise<TokenSet & { raw: any }> {
    const res = await this.http(this.o.endpoints.tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: this.o.clientId, client_secret: this.o.clientSecret, ...form }).toString() });
    const body = await this.json(res);
    if (!res.ok) {
      if (res.status === 400 && /invalid_grant/.test(String(body.error))) throw new DriveError("AUTH_REVOKED", "the authorisation was revoked or expired");
      if (res.status >= 500) throw new DriveError("TRANSIENT", "token endpoint unavailable");
      throw new DriveError("REJECTED", "token request refused");
    }
    return { accessToken: String(body.access_token), refreshToken: body.refresh_token ? String(body.refresh_token) : undefined, expiresAtMs: Date.now() + Number(body.expires_in ?? 3600) * 1000, scope: String(body.scope ?? ""), raw: undefined };
  }
  async exchangeCode(code: string, verifier: string): Promise<TokenSet> {
    const t = await this.tokenCall({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: this.o.redirectUri });
    // least privilege is verified, not assumed: a grant wider than drive.file (or without it) is refused
    const scopes = t.scope.split(" ").filter(Boolean);
    if (!scopes.includes(DRIVE_SCOPE) || scopes.some((s) => s !== DRIVE_SCOPE && !/^(openid|email|profile)$/.test(s))) throw new DriveError("FORBIDDEN", "granted scope is not exactly drive.file");
    if (!t.refreshToken) throw new DriveError("REJECTED", "no refresh token was issued; consent must be repeated");
    return t;
  }
  async refresh(refreshToken: string): Promise<TokenSet> {
    const t = await this.tokenCall({ grant_type: "refresh_token", refresh_token: refreshToken });
    return { ...t, refreshToken };
  }
  /** Best effort: a revoke failure must not leave the connection looking active locally, so callers delete the local token regardless. */
  async revoke(token: string): Promise<boolean> {
    try { const res = await this.http(this.o.endpoints.revokeUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }).toString() }); return res.ok; }
    catch { return false; }
  }

  // ---- Drive ----
  private auth(token: string) { return { authorization: `Bearer ${token}` }; }
  async createFolder(token: string, name: string): Promise<string> {
    const res = await this.http(`${this.o.endpoints.apiBase}/files?fields=id`, { method: "POST", headers: { ...this.auth(token), "content-type": "application/json" }, body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder" }) });
    const b = await this.json(res); if (!res.ok) throw this.classify(res, b);
    return String(b.id);
  }
  /** Looks up a file this app already uploaded for this export id (drive.file scope can only see its own files). */
  async findByExportId(token: string, exportId: string, parentId: string): Promise<string | null> {
    const q = `appProperties has { key='kxExportId' and value='${exportId.replace(/[^A-Za-z0-9_.:-]/g, "")}' } and '${parentId.replace(/[^A-Za-z0-9_-]/g, "")}' in parents and trashed=false`;
    const res = await this.http(`${this.o.endpoints.apiBase}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`, { headers: this.auth(token) });
    const b = await this.json(res); if (!res.ok) throw this.classify(res, b);
    return b.files?.[0]?.id ?? null;
  }
  async startSession(token: string, f: UploadInput): Promise<string> {
    const res = await this.http(`${this.o.endpoints.uploadBase}/files?uploadType=resumable&fields=id`, {
      method: "POST", headers: { ...this.auth(token), "content-type": "application/json; charset=UTF-8", "x-upload-content-type": f.mimeType, "x-upload-content-length": String(f.bytes.byteLength) },
      body: JSON.stringify({ name: f.name, parents: [f.parentId], appProperties: { kxExportId: f.exportId } }),
    });
    if (!res.ok) throw this.classify(res, await this.json(res));
    const loc = res.headers.get("location"); if (!loc) throw new DriveError("REJECTED", "Drive returned no upload session");
    return loc;
  }
  /** Asks the server how much it has: PUT with an empty body and `bytes *\/total`. */
  async queryOffset(token: string, sessionUri: string, total: number): Promise<{ done: boolean; fileId?: string; offset: number }> {
    const res = await this.http(sessionUri, { method: "PUT", headers: { ...this.auth(token), "content-range": `bytes */${total}`, "content-length": "0" } });
    return this.afterChunk(res);
  }
  private async afterChunk(res: Response): Promise<{ done: boolean; fileId?: string; offset: number }> {
    if (res.status === 200 || res.status === 201) { const b = await this.json(res); return { done: true, fileId: String(b.id), offset: -1 }; }
    if (res.status === 308) { const m = /bytes=0-(\d+)/.exec(res.headers.get("range") ?? ""); return { done: false, offset: m ? Number(m[1]) + 1 : 0 }; }
    throw this.classify(res, await this.json(res));
  }
  /**
   * Uploads (or resumes) a file. `state` is updated after every acknowledged chunk so the caller can persist it and survive a crash.
   * On a network error the caller gets a retryable DriveError; calling `upload` again with the same state asks the server for the offset first.
   */
  async upload(getToken: () => Promise<string>, f: UploadInput, state: UploadState, onProgress?: (s: UploadState) => void | Promise<void>): Promise<string> {
    const total = f.bytes.byteLength;
    if (total === 0) throw new DriveError("REJECTED", "empty file");
    if (!state.sessionUri) {
      const existing = await this.findByExportId(await getToken(), f.exportId, f.parentId);
      if (existing) return existing; // a previous attempt finished but its answer was lost
      state.sessionUri = await this.startSession(await getToken(), f); state.offset = 0;
      await onProgress?.(state);
    } else {
      const q = await this.queryOffset(await getToken(), state.sessionUri, total);
      if (q.done) return q.fileId!;
      state.offset = q.offset; await onProgress?.(state);
    }
    while (true) {
      const start = state.offset; const end = Math.min(start + this.o.chunkBytes, total);
      const res = await this.http(state.sessionUri, { method: "PUT", headers: { ...this.auth(await getToken()), "content-range": `bytes ${start}-${end - 1}/${total}`, "content-length": String(end - start) }, body: f.bytes.subarray(start, end) as unknown as BodyInit });
      const r = await this.afterChunk(res);
      if (r.done) return r.fileId!;
      state.offset = r.offset; await onProgress?.(state);
      if (state.offset >= total) throw new DriveError("TRANSIENT", "server reports all bytes but no file id; will re-query");
    }
  }
}
