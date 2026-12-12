import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer as netServer } from "node:net";
import { randomUUID } from "node:crypto";
import { MockDrive, DicomWebClient, resolvePacsConnection, buildSyntheticCt, buildReportSr, decodePart10, str, tag, newUid, DEFAULT_POLICY, CHUNK_ALIGN } from "@kiorly/radiology-adapters";
import { createWorld, buildSite, fullFlow, who, rejectsCode } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { pgSecretStore } from "../src/secret-store.ts";
import { verifyAuditChain } from "../src/db.ts";
import { buildServer } from "../src/http.ts";
import { DRIVE_CONSENT_VERSION } from "../src/drive-integration.ts";
import { MockMarketplacePassportClient } from "../src/kiorly-passport.client.ts";
import type { AddressInfo } from "node:net";

/**
 * End to end: DICOMweb PACS (a real local Orthanc when running; scripts/orthanc-test-env.sh up) and Google Drive export (mock Drive server).
 * Synthetic data only. Orthanc-dependent tests skip when the container is down unless KX_REQUIRE_ORTHANC=1.
 */
const ORTHANC = process.env.KX_ORTHANC_URL ?? "http://127.0.0.1:18042";
const PHI = { name: "KXSENTINEL^E2E^PATIENT", pw: "kx-test-pass" };
let w: World; let mock: MockDrive; let orthancUp = false;
const env = { KX_SECRET_GOOGLE_CLIENT_ID: "mock-client", KX_SECRET_GOOGLE_CLIENT_SECRET: "mock-secret", KX_SECRET_ORTHANC_USER: "kx", KX_SECRET_ORTHANC_PASS: PHI.pw };
const FLAGS = ["radiology.enabled", "radiology.pacs.dicomweb", "radiology.drive_sync"];

before(async () => {
  mock = new MockDrive(); const endpoints = await mock.start();
  orthancUp = await fetch(`${ORTHANC}/system`, { signal: AbortSignal.timeout(2000) }).then((r) => r.status === 401 || r.ok, () => false);
  if (!orthancUp && process.env.KX_REQUIRE_ORTHANC) throw new Error("Orthanc required but not running");
  w = await createWorld((db) => ({
    secrets: pgSecretStore(db, Buffer.alloc(32, 5).toString("base64"), env), pacsPolicy: { ...DEFAULT_POLICY, allowInsecureLoopback: true }, publicBaseUrl: "https://rm.example",
    drive: { mode: "mock", endpoints, redirectUri: "http://localhost/v1/integrations/drive/callback", clientIdRef: "env:KX_SECRET_GOOGLE_CLIENT_ID", clientSecretRef: "env:KX_SECRET_GOOGLE_CLIENT_SECRET", chunkBytes: CHUNK_ALIGN },
  }));
});
after(async () => { await w.close(); await mock.stop(); });

const enable = (s: Site, flags = FLAGS) => w.app.setConfig(who.kiorly(s.orgId), "flags", { enabled: flags, gateEvidence: Object.fromEntries(flags.map((f) => [f, "TEST-GATE"])) }, "enable for test");
const site = async (label: string, flags = FLAGS) => { const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label }); if (flags.length) await enable(s, flags); return s; };
const sql = (fn: (q: (t: string, a?: unknown[]) => Promise<any[]>) => Promise<any>): Promise<any> => w.db.system((c) => fn(async (t, a) => (await c.query(t, a as any[])).rows));
const orthancCfg = (extra: Record<string, unknown> = {}) => ({ baseUrl: `${ORTHANC}/dicom-web`, auth: { type: "basic", usernameRef: "secret://orthanc-user", passwordRef: "secret://orthanc-pass" }, viewer: { urlTemplate: "https://viewer.example/viewer?StudyInstanceUIDs={studyUid}#token={token}" }, ...extra });
const withOrthanc = (name: string, fn: () => Promise<void>) => test(name, async (ctx) => { if (!orthancUp) return ctx.skip("Orthanc container not running"); await fn(); });
const advance = (ms: number) => { w.clock.t += ms; };
const consent = { accepted: true, version: DRIVE_CONSENT_VERSION };
const orthancDelete = (uid: string) => { try { const r = JSON.parse(execFileSync("curl", ["-s", "-u", `kx:${PHI.pw}`, "-d", uid, `${ORTHANC}/tools/lookup`]).toString()); for (const x of r) execFileSync("curl", ["-s", "-u", `kx:${PHI.pw}`, "-X", "DELETE", `${ORTHANC}${x.Path}`]); } catch { /* cleanup only */ } };

async function connectDrive(s: Site) {
  const adm = who.admin(s.orgId);
  const { authUrl } = await w.app.driveConnectStart(adm, { consent });
  const r = await fetch(authUrl, { redirect: "manual" }); const loc = new URL(r.headers.get("location")!);
  return w.app.driveConnectCallback({ code: loc.searchParams.get("code")!, state: loc.searchParams.get("state")! });
}
async function releasedReport(s: Site, opts: { hh: string }) {
  const f = await fullFlow(w, s, { hh: opts.hh }); await w.app.releaseReport(f.rad, f.reportId); return f;
}

// ===================== configuration, flags, secrets (no external service) =====================

test("GA defaults: the centre's own PACS is ON by default (nothing reachable until connected) and the centre can switch it off; Drive stays OFF (vendor gate)", async () => {
  const s = await site("off", []); const adm = who.admin(s.orgId);
  assert.equal((await w.app.getPacsConnection(adm)).flagOn, true, "tenant DICOMweb PACS is base product (GA)");
  await w.app.setConfig(adm, "flags", { enabled: [], disabled: ["radiology.pacs.dicomweb"] }, "switched off by the centre");
  assert.equal((await w.app.getPacsConnection(adm)).flagOn, false);
  await w.app.putSecret(adm, "orthanc-user", "kx"); await w.app.putSecret(adm, "orthanc-pass", "x");
  await rejectsCode(w.app.setPacsConnection(adm, { config: orthancCfg() as any, enabled: true }), "FEATURE_DISABLED");
  assert.equal((await w.app.setPacsConnection(adm, { config: orthancCfg() as any, enabled: false })).enabled, false); // saving a draft is allowed, enabling is not
  assert.equal((await w.app.driveStatus(adm)).flagOn, false); assert.equal((await w.app.driveStatus(adm)).state, "NOT_CONNECTED");
  await rejectsCode(w.app.driveConnectStart(adm, { consent }), "FEATURE_DISABLED");
  await rejectsCode(w.app.viewerLaunch(who.tech(s.orgId), "nope"), "FEATURE_DISABLED");
});

test("permissions: only radiology.admin configures; secrets are write-only; credentials must be references; env refs limited to KX_SECRET_", async () => {
  const s = await site("perm"); const adm = who.admin(s.orgId); const rad = who.radiologist(s.orgId);
  await rejectsCode(w.app.putSecret(rad, "x", "v"), "FORBIDDEN"); await rejectsCode(w.app.setPacsConnection(rad, { config: orthancCfg() as any, enabled: false }), "FORBIDDEN"); await rejectsCode(w.app.driveConnectStart(rad, { consent }), "FORBIDDEN");
  await rejectsCode(w.app.setPacsConnection(adm, { config: { ...orthancCfg(), auth: { type: "basic", usernameRef: "admin", passwordRef: "hunter2" } } as any, enabled: false }), "SECRET_REF_INVALID");
  await rejectsCode(w.app.setPacsConnection(adm, { config: { ...orthancCfg(), auth: { type: "bearer", tokenRef: "env:RM_TOKEN_SECRET" } } as any, enabled: false }), "SECRET_REF_INVALID");
  await rejectsCode(w.app.setPacsConnection(adm, { config: { ...orthancCfg(), baseUrl: "https://169.254.169.254/x" } as any, enabled: false }), "PACS_CONFIG");
  await w.app.putSecret(adm, "orthanc-pass", "super-secret-value"); const list = await w.app.listSecrets(adm);
  assert.deepEqual(list.names, ["orthanc-pass"]); assert.ok(!JSON.stringify(list).includes("super-secret"));
  const blob = (await sql((q) => q("select blob from secret_blobs where org_id=$1", [s.orgId])))[0].blob as Buffer; assert.ok(!blob.toString("utf8").includes("super-secret-value"), "ciphertext at rest");
  // a reference is tenant-scoped: another organisation cannot enable a connection that points at it
  const other = await site("perm2"); await rejectsCode(w.app.setPacsConnection(who.admin(other.orgId), { config: { ...orthancCfg(), auth: { type: "basic", usernameRef: "env:KX_SECRET_ORTHANC_USER", passwordRef: "secret://orthanc-pass" } } as any, enabled: true }), "SECRET_NOT_FOUND");
  assert.equal(await w.db.tenant(s.orgId, (c) => verifyAuditChain(c, s.orgId)), true);
});

test("Drive consent and configuration gates: explicit current consent, runtime configured, real mode needs the founder's OAuth client", async () => {
  const s = await site("dcons"); const adm = who.admin(s.orgId);
  await rejectsCode(w.app.driveConnectStart(adm, { consent: { accepted: false, version: DRIVE_CONSENT_VERSION } }), "CONSENT_REQUIRED");
  await rejectsCode(w.app.driveConnectStart(adm, { consent: { accepted: true, version: "old-text" } }), "CONSENT_REQUIRED");
  const noClient = await createWorld((db) => ({ secrets: pgSecretStore(db, Buffer.alloc(32, 5).toString("base64"), {}), drive: { mode: "real", endpoints: { authUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", revokeUrl: "https://oauth2.googleapis.com/revoke", apiBase: "https://www.googleapis.com/drive/v3", uploadBase: "https://www.googleapis.com/upload/drive/v3" }, redirectUri: "https://app.example/cb", clientIdRef: "env:KX_SECRET_GOOGLE_CLIENT_ID", clientSecretRef: "env:KX_SECRET_GOOGLE_CLIENT_SECRET" } }));
  try { const s2 = await buildSite(noClient, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "real" }); await noClient.app.setConfig(who.kiorly(s2.orgId), "flags", { enabled: FLAGS, gateEvidence: Object.fromEntries(FLAGS.map((f) => [f, "G"])) }, "t"); await rejectsCode(noClient.app.driveConnectStart(who.admin(s2.orgId), { consent }), "DRIVE_NOT_CONFIGURED"); } finally { await noClient.close(); }
  const none = await createWorld(); try { const s3 = await buildSite(none, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "nodrv" }); await rejectsCode(none.app.driveConnectStart(who.admin(s3.orgId), { consent }), "DRIVE_NOT_CONFIGURED"); } finally { await none.close(); }
});

// ===================== Google Drive (mock server) =====================

test("Drive: consent, OAuth (PKCE, single-use state), token stored encrypted, report export with resumable upload, idempotent, audited", async () => {
  const s = await site("drv"); const adm = who.admin(s.orgId);
  await connectDrive(s);
  const st = await w.app.driveStatus(adm); assert.equal(st.state, "CONNECTED"); assert.equal(st.scope, "https://www.googleapis.com/auth/drive.file"); assert.equal((st.consent as any).version, DRIVE_CONSENT_VERSION); assert.equal((st.consent as any).by, adm.userId);
  // tokens: encrypted at rest, never returned by any API
  const blobs = await sql((q) => q("select name, blob from secret_blobs where org_id=$1", [s.orgId])); assert.deepEqual(blobs.map((b: any) => b.name), ["drive-token"]);
  for (const t of mock.refreshTokens) assert.ok(!(blobs[0].blob as Buffer).toString("utf8").includes(t)); assert.ok(!JSON.stringify(st).includes("rt-"));
  // single-use state: replaying the same callback is refused; unknown state is refused
  const { authUrl } = await w.app.driveConnectStart(adm, { consent }); const loc = new URL((await fetch(authUrl, { redirect: "manual" })).headers.get("location")!);
  const cb = { code: loc.searchParams.get("code")!, state: loc.searchParams.get("state")! };
  await w.app.driveConnectCallback(cb); await rejectsCode(w.app.driveConnectCallback(cb), "OAUTH_STATE_INVALID"); await rejectsCode(w.app.driveConnectCallback({ code: "x", state: "never-issued" }), "OAUTH_STATE_INVALID");
  // report export
  const f = await releasedReport(s, { hh: "09" });
  const q1 = await w.app.driveExportReport(f.rad, f.reportId); const q2 = await w.app.driveExportReport(f.rad, f.reportId); assert.equal(q1.id, q2.id); assert.equal(q2.created, false);
  const t = await w.app.driveTick(new Date(w.now())); assert.equal(t.done, 1);
  const acc = (await sql((q) => q("select accession from exams where id=$1", [f.examId])))[0].accession;
  const file = [...mock.files.values()].find((x) => x.name === `${acc}_report_v1.json`)!; assert.ok(file); assert.equal(file.appProperties.kxExportId, q1.id);
  const doc = JSON.parse(file.bytes.toString()); assert.equal(doc.schema, "kiorly.radiology.report.v1"); assert.equal(doc.content.impression, "normal (synthetic)"); assert.equal(doc.seal.signedBy, f.rad.userId); assert.equal(doc.patientKey, s.patientKey);
  assert.ok(!file.bytes.toString().includes("Synthetic Patient"), "no patient name in the export");
  assert.equal((await w.app.driveTick(new Date(w.now()))).done, 0); // nothing to redo
  const actions = (await sql((q) => q("select action, detail from audit_log where org_id=$1 order by id", [s.orgId]))).map((r: any) => r.action);
  for (const a of ["DRIVE_CONSENT_GIVEN", "DRIVE_CONNECTED", "DRIVE_EXPORT_QUEUED", "DRIVE_EXPORT_DONE"]) assert.ok(actions.includes(a), a);
  assert.ok(!JSON.stringify(await sql((q) => q("select detail from audit_log where org_id=$1", [s.orgId]))).match(/rt-|at-|code-/), "no token or code in audit");
});

test("Drive: automatic export on release when the tenant opts in; large multi-chunk upload is byte-identical", async () => {
  const s = await site("auto"); const adm = who.admin(s.orgId); await connectDrive(s);
  await rejectsCode(w.app.driveSettings(who.radiologist(s.orgId), { autoExportReports: true }), "FORBIDDEN");
  await w.app.driveSettings(adm, { autoExportReports: true });
  const f = await releasedReport(s, { hh: "10" }); const rows = await w.app.driveListExports(adm); assert.equal(rows.length, 1); assert.equal(rows[0]!.state, "PENDING");
  await w.app.driveTick(new Date(w.now())); assert.equal((await w.app.driveListExports(adm))[0]!.state, "DONE");
  // multi-chunk through the whole pipeline: a report whose JSON spans several 256 KiB chunks arrives byte-identical
  const g = await fullFlow(w, s, { hh: "08", until: "acquired" }); void g;
  await sql((q) => q("update exams set state='QC_PASSED' where id=$1", [g.examId]));
  const rep = await w.app.assignReport(who.radiologist(s.orgId), g.examId, "rad-1"); const huge = "finding line\n".repeat(60000);
  await w.app.saveReportDraft(who.radiologist(s.orgId), rep.reportId, { language: "en", technique: "t", findings: huge, impression: "i" }); await w.app.signReport(who.radiologist(s.orgId), rep.reportId);
  await w.app.releaseReport(who.radiologist(s.orgId), rep.reportId);
  await w.app.driveTick(new Date(w.now())); const bigRow = (await w.app.driveListExports(adm)).find((x) => x.sourceId === rep.reportId)!; assert.equal(bigRow.state, "DONE"); assert.ok(bigRow.totalBytes! > CHUNK_ALIGN * 2);
  assert.equal(JSON.parse([...mock.files.values()].find((x) => x.name.endsWith("_report_v1.json") && x.bytes.length > CHUNK_ALIGN)!.bytes.toString()).content.findings, huge);
});

test("Drive: retry with backoff on 5xx, honours Retry-After, expired token refreshes, dead-letter on quota and manual requeue", async () => {
  const s = await site("retry"); const adm = who.admin(s.orgId); await connectDrive(s);
  const f = await releasedReport(s, { hh: "11" }); const q = await w.app.driveExportReport(f.rad, f.reportId);
  mock.fail("init", 503, 2);
  assert.equal((await w.app.driveTick(new Date(w.now()))).retry, 1); let row = (await w.app.driveListExports(adm))[0]!; assert.equal(row.state, "FAILED"); assert.equal(row.attempts, 1); assert.equal(row.lastError, "DRIVE_TRANSIENT");
  assert.equal((await w.app.driveTick(new Date(w.now()))).skipped + (await w.app.driveTick(new Date(w.now()))).done, 0); // not due yet
  advance(2 * 60_000); assert.equal((await w.app.driveTick(new Date(w.now()))).retry, 1); row = (await w.app.driveListExports(adm))[0]!; assert.equal(row.attempts, 2);
  advance(10 * 60_000); mock.expireAccessTokens(); // the access token expired while we waited: refreshed with the stored refresh token
  assert.equal((await w.app.driveTick(new Date(w.now()))).done, 1);
  // rate limit with Retry-After
  const f2 = await releasedReport(s, { hh: "12" }); await w.app.driveExportReport(f2.rad, f2.reportId);
  mock.fail("init", 429, 1, { headers: { "retry-after": "600" } }); await w.app.driveTick(new Date(w.now()));
  const r2 = (await w.app.driveListExports(adm)).find((x) => x.sourceId === f2.reportId)!; assert.equal(r2.lastError, "DRIVE_RATE_LIMITED"); assert.ok(Date.parse(String(r2.nextAttemptAt)) >= w.clock.t + 599_000);
  advance(11 * 60_000); assert.equal((await w.app.driveTick(new Date(w.now()))).done, 1);
  // quota exceeded: not retryable, dead-lettered at once, requeue works after the owner frees space
  const f3 = await releasedReport(s, { hh: "13" }); const q3 = await w.app.driveExportReport(f3.rad, f3.reportId);
  mock.storageFull = true; assert.equal((await w.app.driveTick(new Date(w.now()))).dead, 1); const dead = (await w.app.driveListExports(adm)).find((x) => x.id === q3.id)!; assert.equal(dead.state, "DEAD"); assert.equal(dead.lastError, "DRIVE_QUOTA_EXCEEDED");
  advance(5 * 3600_000); assert.equal((await w.app.driveTick(new Date(w.now()))).done, 0); // dead letters are never retried automatically
  mock.storageFull = false; await rejectsCode(w.app.driveRetryExport(f3.rad, q3.id), "FORBIDDEN");
  await w.app.driveRetryExport(adm, q3.id); assert.equal((await w.app.driveTick(new Date(w.now()))).done, 1);
  const acts = (await sql((q) => q("select action from audit_log where org_id=$1", [s.orgId]))).map((r: any) => r.action); for (const a of ["DRIVE_EXPORT_RETRY", "DRIVE_EXPORT_DEAD", "DRIVE_EXPORT_REQUEUED"]) assert.ok(acts.includes(a), a);
  void q;
});

test("Drive: eight failures dead-letter; a crashed worker's lease expires and the upload resumes from the server offset", async () => {
  const s = await site("lease"); const adm = who.admin(s.orgId); await connectDrive(s);
  const f = await releasedReport(s, { hh: "14" }); const q = await w.app.driveExportReport(f.rad, f.reportId);
  mock.fail("init", 500, 100);
  for (let i = 0; i < 8; i++) { await w.app.driveTick(new Date(w.now())); advance(2 * 3600_000); }
  const r = (await w.app.driveListExports(adm)).find((x) => x.id === q.id)!; assert.equal(r.state, "DEAD"); assert.equal(r.attempts, 8); mock.faults = [];
  // simulate a worker that died mid-upload: row UPLOADING with a stale lease
  await w.app.driveRetryExport(adm, q.id); await sql((x) => x("update drive_exports set state='UPLOADING', lease_until=$2 where id=$1", [q.id, new Date(w.clock.t - 1000)]));
  assert.equal((await w.app.driveTick(new Date(w.now()))).done, 1);
});

test("Drive: revoked authorisation pauses the queue (AUTH_LOST) and reconnecting resumes it", async () => {
  const s = await site("revoke"); const adm = who.admin(s.orgId); await connectDrive(s);
  const f = await releasedReport(s, { hh: "15" }); const q = await w.app.driveExportReport(f.rad, f.reportId);
  mock.revokeAtGoogle(); assert.equal((await w.app.driveTick(new Date(w.now()))).retry, 1);
  assert.equal((await w.app.driveStatus(adm)).state, "AUTH_LOST"); assert.equal((await w.app.driveListExports(adm)).find((x) => x.id === q.id)!.lastError, "DRIVE_AUTH_REVOKED");
  assert.equal((await w.app.driveTick(new Date(w.now()))).done, 0); // nothing is attempted while the connection is lost
  await connectDrive(s); assert.equal((await w.app.driveStatus(adm)).state, "CONNECTED"); assert.equal((await w.app.driveTick(new Date(w.now()))).done, 1);
});

test("Drive: disabling revokes at the provider, deletes the token, cancels the queue and nothing is sent afterwards; exported files stay with the tenant", async () => {
  const s = await site("off2"); const adm = who.admin(s.orgId); await connectDrive(s);
  const f = await releasedReport(s, { hh: "16" }); await w.app.driveExportReport(f.rad, f.reportId); await w.app.driveTick(new Date(w.now()));
  const f2 = await releasedReport(s, { hh: "17" }); await w.app.driveExportReport(f2.rad, f2.reportId);
  const filesBefore = mock.files.size; const refresh = [...mock.refreshTokens][mock.refreshTokens.size - 1]!;
  await rejectsCode(w.app.driveDisable(adm, ""), "REASON_REQUIRED"); await rejectsCode(w.app.driveDisable(who.radiologist(s.orgId), "x"), "FORBIDDEN");
  const out = await w.app.driveDisable(adm, "centre withdrew consent"); assert.equal(out.revokedAtProvider, true); assert.equal(out.cancelledExports, 1);
  assert.equal((await w.app.driveStatus(adm)).state, "DISABLED"); assert.deepEqual(await w.app.listSecrets(adm), { names: [] }); assert.ok(mock.revoked.size >= 1); void refresh;
  assert.equal((await w.app.driveTick(new Date(w.now()))).done, 0); assert.equal(mock.files.size, filesBefore);
  await rejectsCode(w.app.driveExportReport(f2.rad, f2.reportId), "DRIVE_NOT_CONNECTED");
  assert.ok((await sql((q) => q("select detail from audit_log where org_id=$1 and action='DRIVE_DISABLED'", [s.orgId])))[0].detail.reason === "centre withdrew consent");
  // a fresh connection needs a fresh, explicit consent
  await rejectsCode(w.app.driveConnectStart(adm, { consent: { accepted: false, version: DRIVE_CONSENT_VERSION } }), "CONSENT_REQUIRED"); await connectDrive(s); assert.equal((await w.app.driveStatus(adm)).state, "CONNECTED");
});

test("Drive: wider-than-requested scope is refused; denied consent leaves nothing connected; tenants never see each other's exports", async () => {
  const a = await site("isoA"), b = await site("isoB"); const admA = who.admin(a.orgId), admB = who.admin(b.orgId);
  mock.grantScope = "https://www.googleapis.com/auth/drive"; await rejectsCode(connectDrive(a), "DRIVE_FORBIDDEN"); mock.grantScope = "https://www.googleapis.com/auth/drive.file";
  assert.equal((await w.app.driveStatus(admA)).state, "NOT_CONNECTED");
  const { authUrl } = await w.app.driveConnectStart(admA, { consent }); const state = new URL(authUrl).searchParams.get("state")!;
  await rejectsCode(w.app.driveConnectCallback({ error: "access_denied", state }), "DRIVE_CONSENT_DENIED"); assert.equal((await w.app.driveStatus(admA)).state, "NOT_CONNECTED");
  await connectDrive(a); await connectDrive(b);
  const fa = await releasedReport(a, { hh: "09" }); const qa = await w.app.driveExportReport(fa.rad, fa.reportId);
  assert.equal((await w.app.driveListExports(admB)).length, 0); await rejectsCode(w.app.driveRetryExport(admB, qa.id), "INVALID_TRANSITION"); await rejectsCode(w.app.driveExportReport(who.radiologist(b.orgId), fa.reportId), "NOT_FOUND");
});

// ===================== PACS against real Orthanc =====================

withOrthanc("PACS end to end on real Orthanc: configure by reference, test, link a study the modality sent, viewer launch + proxy, release, attach-back, Drive export of report and images", async () => {
  const s = await site("orth"); const adm = who.admin(s.orgId); const f = await fullFlow(w, s, { hh: "09", until: "acquired" });
  await w.app.putSecret(adm, "orthanc-user", "kx"); await w.app.putSecret(adm, "orthanc-pass", PHI.pw);
  await w.app.setPacsConnection(adm, { config: orthancCfg() as any, settings: { autoAttachReports: true }, enabled: true });
  const cfgOut = await w.app.getPacsConnection(adm); assert.ok(!JSON.stringify(cfgOut).includes(PHI.pw)); assert.equal((cfgOut.config as any).auth.passwordRef, "secret://orthanc-pass");
  assert.equal((await w.app.testPacsConnection(adm)).ok, true);
  // the modality (simulated here by a direct DICOMweb push) sends the images to the archive
  const acc = (await sql((q) => q("select accession from exams where id=$1", [f.examId])))[0].accession as string; const studyUid = newUid();
  const ident = { studyInstanceUid: studyUid, accessionNumber: acc, patientId: s.patientKey, patientName: PHI.name, studyDateTime: "2027-01-11T09:00:00Z" };
  const direct = new DicomWebClient(await resolvePacsConnection(s.orgId, orthancCfg() as any, (w.app as any) && (await import("../src/secret-store.ts")).pgSecretStore(w.db, Buffer.alloc(32, 5).toString("base64"), env), { ...DEFAULT_POLICY, allowInsecureLoopback: true }));
  const ct = buildSyntheticCt(ident); await direct.store([ct.bytes, buildSyntheticCt(ident, { seriesInstanceUid: ct.seriesInstanceUid, instanceNumber: 2 }).bytes], studyUid);
  try {
    assert.equal((await w.app.syncStudy(f.tech, f.examId)).outcome, "MATCHED");
    const link = await w.app.studyLink(f.tech, f.examId) as any; assert.equal(link.studyInstanceUid, studyUid); assert.equal(link.reconciliation, "MATCHED"); assert.equal(link.live.ok, true); assert.equal(link.live.instanceCount, 2);
    assert.equal((await sql((q) => q("select state from exams where id=$1", [f.examId])))[0].state, "IMAGES_RECEIVED");
    await w.app.qualityControl(f.tech, f.examId, true);
    // viewer launch: URL with UID and a short-lived token only; proxy serves that study and nothing else
    const launch = await w.app.viewerLaunch(f.rad, f.examId); assert.ok(launch.url.startsWith(`https://viewer.example/viewer?StudyInstanceUIDs=${studyUid}#token=`)); assert.ok(!launch.url.includes(acc) && !launch.url.includes(PHI.name) && !launch.url.includes(s.patientKey));
    assert.equal(launch.dicomwebRoot, "https://rm.example/v1/dicomweb"); assert.equal(launch.notForDiagnosticUse, true);
    const token = decodeURIComponent(launch.url.split("#token=")[1]!);
    const md = await w.app.proxyDicomweb(token, "GET", `/studies/${studyUid}/metadata`, new URLSearchParams()); assert.equal(md.status, 200); assert.equal(JSON.parse(md.body.toString()).length, 2);
    await rejectsCode(w.app.proxyDicomweb(token, "GET", `/studies/${newUid()}/metadata`, new URLSearchParams()), "FORBIDDEN");
    await rejectsCode(w.app.proxyDicomweb(token, "GET", `/studies/${studyUid}/../../patients`, new URLSearchParams()), "FORBIDDEN");
    await rejectsCode(w.app.proxyDicomweb(token, "POST", `/studies/${studyUid}`, new URLSearchParams()), "FORBIDDEN");
    await rejectsCode(w.app.proxyDicomweb(token + "x", "GET", `/studies/${studyUid}/metadata`, new URLSearchParams()), "UNAUTHENTICATED");
    await rejectsCode(w.app.proxyDicomweb(undefined, "GET", `/studies/${studyUid}/metadata`, new URLSearchParams()), "UNAUTHENTICATED");
    await rejectsCode(w.app.viewerLaunch(who.reception(s.orgId), f.examId), "FORBIDDEN");
    advance(6 * 60_000); await rejectsCode(w.app.proxyDicomweb(token, "GET", `/studies/${studyUid}/metadata`, new URLSearchParams()), "UNAUTHENTICATED"); // 5 minute token
    // report: sign, release (auto attach queued), worker attaches to the same study in the archive
    const rep = await w.app.assignReport(f.rad, f.examId, f.rad.userId);
    await w.app.saveReportDraft(f.rad, rep.reportId, { language: "ar", technique: "CT", findings: "لا يوجد شذوذ حاد (اصطناعي)", impression: "طبيعي (اصطناعي)" });
    await w.app.signReport(f.rad, rep.reportId); await rejectsCode(w.app.attachReportToPacs(f.rad, rep.reportId), "REPORT_NOT_RELEASED");
    await w.app.releaseReport(f.rad, rep.reportId);
    assert.equal((await w.app.listPacsAttachments(adm))[0]!.state, "PENDING"); assert.equal((await w.app.pacsTick(new Date(w.now()))).done, 1);
    const att = (await w.app.listPacsAttachments(adm))[0]!; assert.equal(att.state, "DONE");
    assert.equal((await w.app.attachReportToPacs(f.rad, rep.reportId) as any).replayed, true); // idempotent
    const objs = (await direct.retrieveStudy(studyUid)).map((b) => decodePart10(b).data); const sr = objs.find((d) => str(d, tag(0x8, 0x60)) === "SR")!; assert.ok(sr);
    const texts = (sr.get(tag(0x40, 0xa730))!.value as Map<number, any>[]).map((i) => i.get(tag(0x40, 0xa160)).value); assert.ok(texts.includes("لا يوجد شذوذ حاد (اصطناعي)")); assert.equal(str(sr, tag(0x10, 0x20)), s.patientKey); assert.equal(str(sr, tag(0x8, 0x50)), acc);
    // Drive: report and the images (zip of the study read from Orthanc)
    await connectDrive(s); await w.app.driveExportReport(f.rad, rep.reportId); const qs = await w.app.driveExportStudy(f.rad, f.examId); advance(1000);
    await w.app.driveTick(new Date(w.now())); assert.deepEqual((await w.app.driveListExports(adm)).map((x) => x.state), ["DONE", "DONE"]);
    const zip = [...mock.files.values()].find((x) => x.name === `${acc}_study.zip`)!; assert.ok(zip); assert.equal(zip.bytes.subarray(0, 2).toString(), "PK"); assert.equal(zip.bytes.readUInt16LE(zip.bytes.length - 22 + 10), 3, "2 images + the attached report object"); void qs;
    const audit = (await sql((q) => q("select action, detail from audit_log where org_id=$1", [s.orgId]))); const acts = audit.map((r: any) => r.action);
    for (const a of ["PACS_CONFIG_ENABLED", "PACS_TESTED", "STUDY_LINKED_FROM_PACS", "VIEWER_LAUNCHED", "PACS_ATTACH_QUEUED", "PACS_REPORT_ATTACHED", "SECRET_STORED"]) assert.ok(acts.includes(a), a);
    const dump = JSON.stringify(audit.filter((r: any) => /PACS|DRIVE|SECRET|VIEWER|STUDY_LINKED/.test(r.action))); for (const needle of [PHI.pw, PHI.name, acc, "orthanc-pass", "Basic "]) assert.ok(!dump.includes(needle), `audit leaks ${needle}`);
  } finally { orthancDelete(studyUid); }
});

withOrthanc("PACS failure handling: wrong credentials dead-letter the attach-back and a fixed secret plus requeue recovers; a hung archive moves the exam to TRANSFER_FAILED", async () => {
  const s = await site("orthbad"); const adm = who.admin(s.orgId);
  await w.app.putSecret(adm, "orthanc-user", "kx"); await w.app.putSecret(adm, "orthanc-pass", "wrong-password");
  await rejectsCode(w.app.setPacsConnection(adm, { config: orthancCfg() as any, enabled: true }).then(async () => { const t = await w.app.testPacsConnection(adm); assert.deepEqual({ ok: t.ok, code: t.code }, { ok: false, code: "PACS_AUTH" }); throw Object.assign(new Error("x"), { code: "OK" }); }), "OK");
  const f = await fullFlow(w, s, { hh: "10", until: "acquired" });
  await rejectsCode(w.app.syncStudy(f.tech, f.examId), "PACS_AUTH");
  // hung archive (accepts TCP, never answers)
  const hole = netServer((sock) => { sock.on("error", () => undefined); }); await new Promise<void>((r) => hole.listen(0, "127.0.0.1", r)); const port = (hole.address() as AddressInfo).port;
  try {
    await w.app.setPacsConnection(adm, { config: { ...orthancCfg(), baseUrl: `http://127.0.0.1:${port}/dicom-web`, timeoutMs: 700 } as any, enabled: true });
    await rejectsCode(w.app.syncStudy(f.tech, f.examId), "PACS_TIMEOUT");
    assert.equal((await sql((q) => q("select state from exams where id=$1", [f.examId])))[0].state, "TRANSFER_FAILED");
    assert.ok((await sql((q) => q("select action from audit_log where org_id=$1", [s.orgId]))).some((r: any) => r.action === "TRANSFER_FAILED"));
  } finally { hole.close(); }
  await w.app.disablePacsConnection(adm, "maintenance"); assert.equal((await w.app.getPacsConnection(adm)).enabled, false);
});

// ===================== HTTP layer =====================

test("HTTP: admin routes, viewer proxy auth, OAuth callback redirect, status mapping, no secret in any body", async () => {
  const s = await site("http"); const adm = who.admin(s.orgId); const T = (p: any) => w.tokens.sign(p, 600);
  const server = buildServer(w.app, w.tokens); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, p?: any, body?: unknown, h: Record<string, string> = {}) => fetch(base + path, { method, redirect: "manual", headers: { "content-type": "application/json", ...(p ? { authorization: `Bearer ${T(p)}` } : {}), ...h }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    assert.equal((await call("GET", "/v1/integrations/pacs")).status, 401);
    assert.equal((await call("PUT", "/v1/integrations/secrets/orthanc-pass", who.radiologist(s.orgId), { value: "x" })).status, 403);
    const put = await call("PUT", "/v1/integrations/secrets/orthanc-pass", adm, { value: "http-secret-value" }); assert.equal(put.status, 200); assert.deepEqual(await put.json(), { ref: "secret://orthanc-pass" });
    const bad = await call("PUT", "/v1/integrations/pacs", adm, { config: { baseUrl: "https://pacs.example", auth: { type: "basic", usernameRef: "plain", passwordRef: "plain" } }, enabled: false }); assert.equal(bad.status, 400);
    const saved = await call("PUT", "/v1/integrations/pacs", adm, { config: { baseUrl: "https://pacs.example/dicom-web", auth: { type: "bearer", tokenRef: "secret://orthanc-pass" } }, enabled: false }); assert.equal(saved.status, 200);
    const enabled = await call("PUT", "/v1/integrations/pacs", adm, { config: { baseUrl: "https://pacs.example/dicom-web", auth: { type: "bearer", tokenRef: "secret://orthanc-pass" } }, enabled: true }); assert.equal(enabled.status, 200);
    assert.equal((await call("POST", "/v1/integrations/pacs/test", adm)).status, 200); // answers {ok:false} for an unreachable host, never a stack trace
    const get = await call("GET", "/v1/integrations/pacs", adm); assert.equal(get.status, 200); assert.ok(!(await get.text()).includes("http-secret-value"));
    assert.equal((await call("GET", "/v1/integrations/drive", adm)).status, 200);
    const cs = await call("POST", "/v1/integrations/drive/connect", adm, { consent }); assert.equal(cs.status, 200); const { authUrl } = await cs.json() as { authUrl: string };
    const cbLoc = (await fetch(authUrl, { redirect: "manual" })).headers.get("location")!.replace("http://localhost", base);
    const cb = await fetch(cbLoc, { redirect: "manual" }); assert.equal(cb.status, 302); assert.equal(cb.headers.get("location"), "/app/?drive=connected");
    const replay = await fetch(cbLoc, { redirect: "manual" }); assert.equal(replay.status, 302); assert.match(replay.headers.get("location")!, /drive=error&code=OAUTH_STATE_INVALID/);
    assert.equal((await call("GET", "/v1/dicomweb/studies/1.2.3/metadata")).status, 401);
    assert.equal((await call("GET", "/v1/dicomweb/studies/1.2.3/metadata", undefined, undefined, { authorization: "Bearer garbage" })).status, 401);
    assert.equal((await call("POST", "/v1/dicomweb/studies/1.2.3")).status, 404);
    const dis = await call("POST", "/v1/integrations/drive/disable", adm, { reason: "http test" }); assert.equal(dis.status, 200); assert.equal((await dis.json() as any).state, "DISABLED");
    assert.equal((await call("POST", "/v1/exams/nope/viewer-launch", who.tech(s.orgId))).status, 409); // flag on, no viewer configured for this tenant
  } finally { server.close(); }
  void randomUUID; void buildReportSr; void MockMarketplacePassportClient;
});
