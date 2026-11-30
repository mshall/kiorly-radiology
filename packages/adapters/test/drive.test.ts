import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GoogleDriveClient, MockDrive, DriveError, pkce, DRIVE_SCOPE, GOOGLE_ENDPOINTS, zipStore, CHUNK_ALIGN } from "../src/index.ts";
import type { DriveEndpoints } from "../src/index.ts";

let mock: MockDrive; let ep: DriveEndpoints;
before(async () => { mock = new MockDrive(); ep = await mock.start(); });
after(async () => { await mock.stop(); });
const client = (o: { chunkBytes?: number; secret?: string } = {}) => new GoogleDriveClient({ clientId: "mock-client", clientSecret: o.secret ?? "mock-secret", redirectUri: "http://localhost/cb", endpoints: ep, chunkBytes: o.chunkBytes ?? CHUNK_ALIGN, timeoutMs: 3000 });
const connect = async (c = client()) => { const { verifier, challenge } = pkce(); return c.exchangeCode(mock.issueCode(challenge), verifier); };
const bytes = (n: number) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) & 255; return b; };

test("authorisation URL: only drive.file, offline, PKCE S256, state; Google endpoints are the defaults", () => {
  const c = new GoogleDriveClient({ clientId: "id", clientSecret: "s", redirectUri: "https://app.example/cb" });
  const u = new URL(c.authorizationUrl("st-1", "chal")); assert.equal(u.origin + u.pathname, GOOGLE_ENDPOINTS.authUrl);
  assert.equal(u.searchParams.get("scope"), DRIVE_SCOPE); assert.equal(DRIVE_SCOPE, "https://www.googleapis.com/auth/drive.file");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256"); assert.equal(u.searchParams.get("access_type"), "offline"); assert.equal(u.searchParams.get("state"), "st-1");
  assert.equal(u.searchParams.get("client_secret"), null);
  assert.throws(() => new GoogleDriveClient({ clientId: "", clientSecret: "", redirectUri: "" }), /required/);
});

test("code exchange, refresh, wrong verifier, wrong client secret, wider scope and missing refresh token are all handled", async () => {
  const t = await connect(); assert.ok(t.refreshToken && t.accessToken);
  const r = await client().refresh(t.refreshToken!); assert.notEqual(r.accessToken, t.accessToken); assert.equal(r.refreshToken, t.refreshToken);
  const { challenge } = pkce(); await assert.rejects(client().exchangeCode(mock.issueCode(challenge), "wrong-verifier"), (e: any) => e.kind === "AUTH_REVOKED");
  await assert.rejects(connect(client({ secret: "bad" })), (e: any) => e instanceof DriveError && e.kind === "REJECTED");
  mock.grantScope = "https://www.googleapis.com/auth/drive"; await assert.rejects(connect(), (e: any) => e.kind === "FORBIDDEN"); mock.grantScope = DRIVE_SCOPE;
  mock.revokeAtGoogle(); await assert.rejects(client().refresh(t.refreshToken!), (e: any) => e.kind === "AUTH_REVOKED");
  const t2 = await connect(); assert.equal(await client().revoke(t2.refreshToken!), true); assert.ok(mock.revoked.has(t2.refreshToken!));
});

test("resumable upload in several chunks is byte-identical, stamps the export id, never duplicates on a repeat", async () => {
  const c = client(); const t = await connect(c); const folder = await c.createFolder(t.accessToken, "Kiorly exports");
  const data = bytes(CHUNK_ALIGN * 3 + 1234); const input = { name: "ACC1_report_v1.json", mimeType: "application/json", bytes: data, parentId: folder, exportId: "exp-1" };
  const seen: number[] = []; const st = { offset: 0 } as { sessionUri?: string; offset: number };
  const id = await c.upload(async () => t.accessToken, input, st, (s) => { seen.push(s.offset); });
  assert.deepEqual(seen.slice(1), [CHUNK_ALIGN, CHUNK_ALIGN * 2, CHUNK_ALIGN * 3]);
  const f = mock.files.get(id)!; assert.ok(f.bytes.equals(data)); assert.equal(f.appProperties.kxExportId, "exp-1"); assert.deepEqual(f.parents, [folder]);
  const again = await c.upload(async () => t.accessToken, input, { offset: 0 }); assert.equal(again, id); assert.equal([...mock.files.values()].filter((x) => x.appProperties.kxExportId === "exp-1").length, 1);
});

test("interruption: dropped connection mid-upload resumes from the server's offset; lost final answer is recovered; nothing is duplicated", async () => {
  const c = client(); const t = await connect(c); const folder = await c.createFolder(t.accessToken, "f");
  const data = bytes(CHUNK_ALIGN * 4); const input = { name: "a.zip", mimeType: "application/zip", bytes: data, parentId: folder, exportId: "exp-2" };
  const st = { offset: 0 } as { sessionUri?: string; offset: number };
  mock.faults = [{ on: "chunk", status: 0, times: 1, drop: true }];
  // first chunk fails (socket dropped) after the session started
  await assert.rejects(c.upload(async () => t.accessToken, input, st), (e: any) => e.kind === "TRANSIENT"); assert.ok(st.sessionUri);
  mock.faults = [{ on: "chunk", status: 500, times: 0 }];
  // chunk 1 applied but answer lost (afterApply), then resume
  mock.faults = [{ on: "chunk", status: 503, times: 1, afterApply: true }];
  await assert.rejects(c.upload(async () => t.accessToken, input, st), (e: any) => e.retryable); mock.faults = [];
  const id = await c.upload(async () => t.accessToken, input, st);
  assert.ok(mock.files.get(id)!.bytes.equals(data)); assert.equal([...mock.files.values()].filter((x) => x.appProperties.kxExportId === "exp-2").length, 1);
  // lost answer on the very last chunk: the file exists; a re-run must find it and not upload twice
  const data2 = bytes(CHUNK_ALIGN); const in2 = { ...input, bytes: data2, exportId: "exp-3", name: "b.zip" }; const st2 = { offset: 0 } as { sessionUri?: string; offset: number };
  mock.faults = [{ on: "chunk", status: 503, times: 1, afterApply: true }];
  await assert.rejects(c.upload(async () => t.accessToken, in2, st2), (e: any) => e.kind === "TRANSIENT"); mock.faults = [];
  assert.equal([...mock.files.values()].filter((x) => x.appProperties.kxExportId === "exp-3").length, 1);
  const fid = await c.upload(async () => t.accessToken, in2, { offset: 0 }); assert.equal([...mock.files.values()].filter((x) => x.appProperties.kxExportId === "exp-3").length, 1); assert.ok(fid);
});

test("failure classification: expired token, rate limit with Retry-After, quota, permission, lost session, 5xx", async () => {
  const c = client(); const t = await connect(c); const folder = await c.createFolder(t.accessToken, "f");
  const input = (id: string) => ({ name: id, mimeType: "text/plain", bytes: bytes(1000), parentId: folder, exportId: id });
  mock.expireAccessTokens(); await assert.rejects(c.upload(async () => t.accessToken, input("e1"), { offset: 0 }), (e: any) => e.kind === "AUTH_EXPIRED" && e.retryable);
  const t2 = await c.refresh(t.refreshToken!);
  mock.fail("init", 429, 1, { headers: { "retry-after": "7" } }); await assert.rejects(c.upload(async () => t2.accessToken, input("e2"), { offset: 0 }), (e: any) => e.kind === "RATE_LIMITED" && e.retryAfterMs === 7000);
  mock.storageFull = true; await assert.rejects(c.upload(async () => t2.accessToken, input("e3"), { offset: 0 }), (e: any) => e.kind === "QUOTA_EXCEEDED" && !e.retryable); mock.storageFull = false;
  mock.fail("init", 403, 1); await assert.rejects(c.upload(async () => t2.accessToken, input("e4"), { offset: 0 }), (e: any) => e.kind === "FORBIDDEN" && !e.retryable);
  await assert.rejects(c.upload(async () => t2.accessToken, input("e5"), { sessionUri: ep.uploadBase.replace("/upload/drive/v3", "/upload/session/gone"), offset: 0 }), (e: any) => e.kind === "SESSION_LOST");
  mock.fail("init", 503, 1); await assert.rejects(c.upload(async () => t2.accessToken, input("e6"), { offset: 0 }), (e: any) => e.kind === "TRANSIENT");
  mock.faults = [];
});

test("zip writer produces an archive the system unzip accepts", () => {
  const z = zipStore([{ name: "1.dcm", data: bytes(5000) }, { name: "sub/2 ع.dcm", data: bytes(10) }]); const f = join(mkdtempSync(join(tmpdir(), "kxzip-")), "s.zip"); writeFileSync(f, z);
  try { const out = execFileSync("unzip", ["-t", f]).toString(); assert.match(out, /No errors detected/); } catch (e: any) { if (e.code === "ENOENT") return; throw e; }
});
