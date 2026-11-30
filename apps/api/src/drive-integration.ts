import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DomainError, canonicalJson, verifySeal } from "@kiorly/radiology-domain";
import type { ReportVersion } from "@kiorly/radiology-domain";
import { GoogleDriveClient, DriveError, pkce, DRIVE_SCOPE, DicomWebClient, resolvePacsConnection, zipStore, DEFAULT_POLICY, decodePart10, str, tag } from "@kiorly/radiology-adapters";
import type { PacsConnectionConfig } from "@kiorly/radiology-adapters";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import type { Deps } from "./deps.ts";
import { flagOn, secretsOf, FLAG_PACS } from "./pacs-integration.ts";

type Row = Record<string, any>;
export const FLAG_DRIVE = "radiology.drive_sync";
/** Bump when the consent wording shown in the admin screen changes: a connection records the version the admin accepted. */
export const DRIVE_CONSENT_VERSION = "drive-consent-2027-01";
export const DRIVE_FOLDER_NAME = "Kiorly Radiology exports";
const TOKEN_SECRET = "drive-token";
const MAX_ATTEMPTS = 8;
const LEASE_MS = 10 * 60_000;
const OAUTH_STATE_TTL_MS = 10 * 60_000;
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const backoffMs = (attempts: number) => Math.min(30_000 * 2 ** (attempts - 1), 3_600_000);

export function driveIntegrationApi(d: Deps) {
  const { db } = d;

  function runtime() { if (!d.drive) throw new DomainError("DRIVE_NOT_CONFIGURED", "Google Drive is not configured on this deployment (RM_DRIVE_MODE)"); return d.drive; }
  async function client(orgId: string): Promise<GoogleDriveClient> {
    const rt = runtime(); const s = secretsOf(d);
    let clientId: string, clientSecret: string;
    try { clientId = await s.resolve(orgId, rt.clientIdRef); clientSecret = await s.resolve(orgId, rt.clientSecretRef); }
    catch { throw new DomainError("DRIVE_NOT_CONFIGURED", "the Google OAuth client id and secret have not been provided yet"); }
    return new GoogleDriveClient({ clientId, clientSecret, redirectUri: rt.redirectUri, endpoints: rt.endpoints, chunkBytes: rt.chunkBytes, fetch: rt.fetch });
  }
  const loadConn = async (c: Tx, orgId: string): Promise<Row | undefined> => (await c.query("select * from drive_connections where org_id=$1", [orgId])).rows[0];

  // ---------- status ----------
  async function status(p: Principal) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      const r = await loadConn(c, p.orgId); const counts = (await c.query("select state, count(*)::int n from drive_exports where org_id=$1 group by state", [p.orgId])).rows;
      return {
        mode: d.drive?.mode ?? "off", flagOn: await flagOn(c, p.orgId, FLAG_DRIVE), consentVersion: DRIVE_CONSENT_VERSION, scope: DRIVE_SCOPE,
        state: r?.state ?? "NOT_CONNECTED", folderName: r?.folder_name ?? null, consent: r?.consent ?? null, settings: r?.settings ?? {}, lastError: r?.last_error ?? null,
        connectedAt: r?.connected_at ?? null, disabledAt: r?.disabled_at ?? null, queue: Object.fromEntries(counts.map((x) => [x.state, x.n])),
      };
    });
  }

  // ---------- consent and connect ----------
  async function connectStart(p: Principal, i: { consent: { accepted: boolean; version: string } }) {
    requirePermission(p, "radiology.admin");
    if (i.consent?.accepted !== true || i.consent.version !== DRIVE_CONSENT_VERSION) throw new DomainError("CONSENT_REQUIRED", "the current consent text must be accepted explicitly");
    const rt = runtime(); const cl = await client(p.orgId);
    const state = randomBytes(32).toString("base64url"); const { verifier, challenge } = pkce(); const h = sha(state);
    await secretsOf(d).put(p.orgId, `drive-pkce-${h.slice(0, 16)}`, verifier);
    await db.tenant(p.orgId, async (c) => {
      if (!(await flagOn(c, p.orgId, FLAG_DRIVE))) throw new DomainError("FEATURE_DISABLED", `${FLAG_DRIVE} is off for this organisation`);
      await c.query("delete from drive_oauth_states where org_id=$1", [p.orgId]); // one pending authorisation per organisation
      await c.query("insert into drive_oauth_states(state_hash,org_id,user_id,consent,expires_at) values($1,$2,$3,$4,$5)", [h, p.orgId, p.userId, JSON.stringify({ by: p.userId, at: d.now(), version: DRIVE_CONSENT_VERSION }), new Date(Date.parse(d.now()) + OAUTH_STATE_TTL_MS)]);
      await audit(c, p.orgId, p.userId, "DRIVE_CONSENT_GIVEN", "drive", p.orgId, { version: DRIVE_CONSENT_VERSION, scope: DRIVE_SCOPE, mode: rt.mode });
    });
    return { authUrl: cl.authorizationUrl(state, challenge), expiresInSeconds: OAUTH_STATE_TTL_MS / 1000, mode: rt.mode };
  }

  /** The OAuth redirect target. No bearer token: the single-use `state` (bound to the organisation, the admin and a PKCE verifier) is the credential. */
  async function connectCallback(q: { code?: string; state?: string; error?: string }) {
    if (!q.state) throw new DomainError("OAUTH_STATE_INVALID", "missing state");
    const h = sha(q.state);
    const st = await db.system(async (c) => { const r = await c.query("delete from drive_oauth_states where state_hash=$1 returning *", [h]); return r.rows[0] as Row | undefined; });
    if (!st) throw new DomainError("OAUTH_STATE_INVALID", "unknown or already used authorisation request");
    const orgId = st.org_id as string; const verifierRef = `secret://drive-pkce-${h.slice(0, 16)}`;
    const verifier = await secretsOf(d).resolve(orgId, verifierRef).catch(() => ""); await secretsOf(d).delete(orgId, verifierRef);
    if (Date.parse(st.expires_at) < Date.parse(d.now()) || !verifier) throw new DomainError("OAUTH_STATE_EXPIRED", "the authorisation request expired; start again");
    if (q.error || !q.code) { await db.tenant(orgId, (c) => audit(c, orgId, st.user_id, "DRIVE_CONSENT_DENIED", "drive", orgId, { reason: String(q.error ?? "no_code").slice(0, 40) })); throw new DomainError("DRIVE_CONSENT_DENIED", "Google authorisation was not granted"); }
    const cl = await client(orgId);
    let tokens; try { tokens = await cl.exchangeCode(q.code, verifier); } catch (e) { await db.tenant(orgId, (c) => audit(c, orgId, st.user_id, "DRIVE_CONNECT_FAILED", "drive", orgId, { code: (e as DomainError).code })); throw e; }
    const folderId = await cl.createFolder(tokens.accessToken, DRIVE_FOLDER_NAME);
    await secretsOf(d).put(orgId, TOKEN_SECRET, JSON.stringify({ refreshToken: tokens.refreshToken, accessToken: tokens.accessToken, expiresAtMs: tokens.expiresAtMs }));
    await db.tenant(orgId, async (c) => {
      await c.query(`insert into drive_connections(org_id,state,token_ref,folder_id,folder_name,scope,consent,connected_at,last_error) values($1,'CONNECTED',$2,$3,$4,$5,$6,$7,null)
        on conflict (org_id) do update set state='CONNECTED', token_ref=$2, folder_id=$3, folder_name=$4, scope=$5, consent=$6, connected_at=$7, last_error=null, disabled_at=null, disabled_by=null, disabled_reason=null, updated_at=now()`,
        [orgId, `secret://${TOKEN_SECRET}`, folderId, DRIVE_FOLDER_NAME, DRIVE_SCOPE, JSON.stringify(st.consent), d.now()]);
      await c.query("update drive_exports set next_attempt_at=$2 where org_id=$1 and state in ('PENDING','FAILED') and last_error='DRIVE_AUTH_REVOKED'", [orgId, d.now()]);
      await audit(c, orgId, st.user_id, "DRIVE_CONNECTED", "drive", orgId, { scope: DRIVE_SCOPE, folder: DRIVE_FOLDER_NAME });
    });
    return { connected: true, orgId };
  }

  /** The way out: revoke at Google (best effort), delete the stored token, stop and cancel the queue. Already exported files stay in the tenant's Drive: they are theirs. */
  async function disable(p: Principal, reason: string) {
    requirePermission(p, "radiology.admin"); if (!reason?.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
    const conn = await db.tenant(p.orgId, (c) => loadConn(c, p.orgId)); if (!conn) throw new DomainError("NOT_FOUND", "no Drive connection");
    let revoked = false;
    try { const raw = JSON.parse(await secretsOf(d).resolve(p.orgId, `secret://${TOKEN_SECRET}`)); revoked = await (await client(p.orgId)).revoke(raw.refreshToken); } catch { /* token already gone or provider unreachable: still disconnect locally */ }
    await secretsOf(d).delete(p.orgId, `secret://${TOKEN_SECRET}`);
    return db.tenant(p.orgId, async (c) => {
      await c.query("update drive_connections set state='DISABLED', token_ref=null, disabled_at=$2, disabled_by=$3, disabled_reason=$4, updated_at=now() where org_id=$1", [p.orgId, d.now(), p.userId, reason]);
      const cancelled = await c.query("update drive_exports set state='CANCELLED', session_uri=null, lease_until=null, updated_at=now() where org_id=$1 and state in ('PENDING','FAILED','UPLOADING')", [p.orgId]);
      await audit(c, p.orgId, p.userId, "DRIVE_DISABLED", "drive", p.orgId, { reason, revokedAtProvider: revoked, cancelledExports: cancelled.rowCount ?? 0 });
      return { state: "DISABLED", revokedAtProvider: revoked, cancelledExports: cancelled.rowCount ?? 0 };
    });
  }

  async function setSettings(p: Principal, s: { autoExportReports?: boolean }) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      const conn = await loadConn(c, p.orgId); if (conn?.state !== "CONNECTED") throw new DomainError("DRIVE_NOT_CONNECTED", "connect Google Drive first");
      const settings = { autoExportReports: !!s.autoExportReports };
      await c.query("update drive_connections set settings=$2, updated_at=now() where org_id=$1", [p.orgId, JSON.stringify(settings)]);
      await audit(c, p.orgId, p.userId, "DRIVE_SETTINGS_CHANGED", "drive", p.orgId, settings);
      return settings;
    });
  }

  // ---------- queue ----------
  async function enqueue(c: Tx, orgId: string, actor: string, kind: "REPORT" | "STUDY", sourceId: string, versionNo: number, name: string): Promise<{ id: string; created: boolean; state: string }> {
    const ex = (await c.query("select id, state from drive_exports where org_id=$1 and kind=$2 and source_id=$3 and version_no=$4", [orgId, kind, sourceId, versionNo])).rows[0] as Row | undefined;
    if (ex) return { id: ex.id, created: false, state: ex.state };
    const id = randomUUID();
    await c.query("insert into drive_exports(id,org_id,kind,source_id,version_no,file_name,created_by,next_attempt_at) values($1,$2,$3,$4,$5,$6,$7,$8)", [id, orgId, kind, sourceId, versionNo, name, actor, d.now()]);
    await audit(c, orgId, actor, "DRIVE_EXPORT_QUEUED", "drive_export", id, { kind, versionNo });
    return { id, created: true, state: "PENDING" };
  }
  async function assertConnected(c: Tx, orgId: string) {
    if (!(await flagOn(c, orgId, FLAG_DRIVE))) throw new DomainError("FEATURE_DISABLED", `${FLAG_DRIVE} is off for this organisation`);
    const conn = await loadConn(c, orgId); if (conn?.state !== "CONNECTED") throw new DomainError("DRIVE_NOT_CONNECTED", "Google Drive is not connected (consent required)");
  }
  async function exportReport(p: Principal, reportId: string) {
    requirePermission(p, "radiology.release");
    return db.tenant(p.orgId, async (c) => {
      await assertConnected(c, p.orgId);
      const rep = (await c.query("select r.*, e.department_id, e.accession from reports r join exams e on e.id=r.exam_id where r.id=$1", [reportId])).rows[0]; if (!rep) throw new DomainError("NOT_FOUND", "report");
      requirePermission(p, "radiology.release", rep.department_id);
      const v = (await c.query("select data from report_versions where report_id=$1 and state='RELEASED' order by version_no desc limit 1", [reportId])).rows[0]?.data as ReportVersion | undefined;
      if (!v) throw new DomainError("REPORT_NOT_RELEASED", "only a released report version is exported");
      return enqueue(c, p.orgId, p.userId, "REPORT", reportId, v.versionNo, `${rep.accession}_report_v${v.versionNo}.json`);
    });
  }
  async function exportStudy(p: Principal, examId: string) {
    requirePermission(p, "radiology.images.view");
    return db.tenant(p.orgId, async (c) => {
      await assertConnected(c, p.orgId);
      const ex = (await c.query("select * from exams where id=$1", [examId])).rows[0]; if (!ex) throw new DomainError("NOT_FOUND", "exam");
      requirePermission(p, "radiology.images.view", ex.department_id);
      const st = (await c.query("select 1 from study_refs where exam_id=$1 and reconciliation='MATCHED'", [examId])).rows[0]; if (!st) throw new DomainError("NO_STUDY", "no reconciled study to export");
      if (!(await flagOn(c, p.orgId, FLAG_PACS))) throw new DomainError("FEATURE_DISABLED", `${FLAG_PACS} is off (images are read from the tenant's PACS)`);
      return enqueue(c, p.orgId, p.userId, "STUDY", examId, 0, `${ex.accession}_study.zip`);
    });
  }
  /** Release hook: queue (no network in the transaction) when the tenant connected Drive and chose automatic report export. */
  async function onReportReleased(c: Tx, p: Principal, r: { reportId: string; versionNo: number; examId: string }) {
    const conn = await loadConn(c, p.orgId);
    if (conn?.state !== "CONNECTED" || !conn.settings?.autoExportReports || !(await flagOn(c, p.orgId, FLAG_DRIVE))) return;
    const ex = (await c.query("select accession from exams where id=$1", [r.examId])).rows[0];
    await enqueue(c, p.orgId, p.userId, "REPORT", r.reportId, r.versionNo, `${ex.accession}_report_v${r.versionNo}.json`);
  }
  const exportView = (r: Row) => ({ id: r.id as string, kind: r.kind as string, sourceId: r.source_id as string, versionNo: r.version_no as number, state: r.state as string, attempts: r.attempts as number, lastError: (r.last_error ?? null) as string | null, uploadedBytes: Number(r.uploaded_bytes), totalBytes: r.total_bytes == null ? null : Number(r.total_bytes), nextAttemptAt: r.next_attempt_at, fileName: r.file_name as string });
  async function listExports(p: Principal) { requirePermission(p, "radiology.admin"); return db.tenant(p.orgId, async (c) => (await c.query("select * from drive_exports where org_id=$1 order by created_at desc limit 200", [p.orgId])).rows.map(exportView)); }
  async function retryExport(p: Principal, id: string) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      await assertConnected(c, p.orgId);
      const r = await c.query("update drive_exports set state='PENDING', attempts=0, next_attempt_at=$3, last_error=null, session_uri=null, uploaded_bytes=0, lease_until=null, updated_at=now() where org_id=$1 and id=$2 and state in ('DEAD','FAILED','CANCELLED') returning *", [p.orgId, id, d.now()]);
      if (!r.rowCount) throw new DomainError("INVALID_TRANSITION", "only failed, dead-lettered or cancelled exports can be requeued");
      await audit(c, p.orgId, p.userId, "DRIVE_EXPORT_REQUEUED", "drive_export", id);
      return exportView(r.rows[0]);
    });
  }

  // ---------- worker ----------
  async function accessToken(orgId: string, cl: GoogleDriveClient, force = false): Promise<string> {
    const s = secretsOf(d); const raw = JSON.parse(await s.resolve(orgId, `secret://${TOKEN_SECRET}`)) as { refreshToken: string; accessToken: string; expiresAtMs: number };
    if (!force && raw.expiresAtMs - 60_000 > Date.now()) return raw.accessToken;
    const t = await cl.refresh(raw.refreshToken);
    await s.put(orgId, TOKEN_SECRET, JSON.stringify({ refreshToken: raw.refreshToken, accessToken: t.accessToken, expiresAtMs: t.expiresAtMs }));
    return t.accessToken;
  }

  async function buildPayload(orgId: string, e: Row): Promise<{ bytes: Uint8Array; mimeType: string }> {
    if (e.kind === "REPORT") {
      return db.tenant(orgId, async (c) => {
        const row = (await c.query("select r.exam_id, x.accession, x.modality, x.patient_key from reports r join exams x on x.id=r.exam_id where r.id=$1", [e.source_id])).rows[0] as Row | undefined;
        const v = (await c.query("select data from report_versions where report_id=$1 and version_no=$2", [e.source_id, e.version_no])).rows[0]?.data as ReportVersion | undefined;
        if (!row || !v || v.state.state !== "RELEASED" || !verifySeal(v)) throw new DomainError("REPORT_NOT_RELEASED", "report version is no longer an exportable released version");
        const doc = { schema: "kiorly.radiology.report.v1", reportId: v.reportId, versionNo: v.versionNo, kind: v.kind, supersedesVersionNo: v.supersedesVersionNo, status: "RELEASED", accession: row.accession, modality: row.modality, patientKey: row.patient_key, content: v.content, seal: v.seal };
        return { bytes: Buffer.from(canonicalJson(doc), "utf8"), mimeType: "application/json" };
      });
    }
    const { cfg, studyUid, accession } = await db.tenant(orgId, async (c) => {
      const conn = (await c.query("select config, enabled from pacs_connections where org_id=$1", [orgId])).rows[0];
      const st = (await c.query("select study_instance_uid, accession from study_refs where exam_id=$1 and reconciliation='MATCHED'", [e.source_id])).rows[0];
      if (!conn?.enabled || !st) throw new DomainError("NO_STUDY", "PACS connection or reconciled study missing");
      return { cfg: conn.config as PacsConnectionConfig, studyUid: st.study_instance_uid as string, accession: st.accession as string };
    });
    const objects = await new DicomWebClient(await resolvePacsConnection(orgId, cfg, secretsOf(d), d.pacsPolicy ?? DEFAULT_POLICY), d.pacsLogger).retrieveStudy(studyUid);
    const files = objects.map((b) => { const ds = decodePart10(b).data; return { name: `${str(ds, tag(0x20, 0xe)) ?? "series"}/${str(ds, tag(0x8, 0x18)) ?? sha(b).slice(0, 16)}.dcm`, data: b }; }).sort((a, b) => a.name.localeCompare(b.name));
    void accession;
    return { bytes: zipStore(files), mimeType: "application/zip" };
  }

  async function processOne(orgId: string, id: string, now: Date): Promise<"DONE" | "RETRY" | "DEAD" | "SKIPPED"> {
    const claimed = await db.tenant(orgId, async (c) => {
      const r = (await c.query("select * from drive_exports where org_id=$1 and id=$2 for update", [orgId, id])).rows[0] as Row | undefined;
      if (!r) return null;
      const free = r.state === "PENDING" || r.state === "FAILED" || (r.state === "UPLOADING" && r.lease_until && new Date(r.lease_until) < now);
      if (!free || new Date(r.next_attempt_at) > now) return null;
      const conn = await loadConn(c, orgId); if (conn?.state !== "CONNECTED" || !(await flagOn(c, orgId, FLAG_DRIVE))) return null;
      await c.query("update drive_exports set state='UPLOADING', lease_until=$3, updated_at=now() where org_id=$1 and id=$2", [orgId, id, new Date(now.getTime() + LEASE_MS)]);
      return { row: r, folderId: conn.folder_id as string };
    });
    if (!claimed) return "SKIPPED";
    const e = claimed.row;
    const fail = async (code: string, dead: boolean, retryAfterMs?: number, keepSession = true) => {
      const attempts = (e.attempts as number) + 1; const isDead = dead || attempts >= MAX_ATTEMPTS;
      await db.tenant(orgId, async (c) => {
        await c.query("update drive_exports set state=$3, attempts=$4, last_error=$5, next_attempt_at=$6, lease_until=null, session_uri=case when $7 then session_uri else null end, updated_at=now() where org_id=$1 and id=$2",
          [orgId, id, isDead ? "DEAD" : "FAILED", attempts, code, new Date(now.getTime() + (retryAfterMs ?? backoffMs(attempts))), keepSession]);
        await audit(c, orgId, e.created_by, isDead ? "DRIVE_EXPORT_DEAD" : "DRIVE_EXPORT_RETRY", "drive_export", id, { code, attempts });
      });
      return isDead ? "DEAD" as const : "RETRY" as const;
    };
    try {
      const cl = await client(orgId);
      const payload = await buildPayload(orgId, e); const hash = sha(payload.bytes);
      let state = { sessionUri: (e.session_uri as string | null) ?? undefined, offset: Number(e.uploaded_bytes) };
      // the source changed since the session started (study re-sent, report re-sealed): a partial upload of different bytes would corrupt the file
      if (e.content_sha256 && e.content_sha256 !== hash) state = { sessionUri: undefined, offset: 0 };
      await db.tenant(orgId, (c) => c.query("update drive_exports set total_bytes=$3, content_sha256=$4 where org_id=$1 and id=$2", [orgId, id, payload.bytes.byteLength, hash]));
      const input = { name: e.file_name as string, mimeType: payload.mimeType, bytes: payload.bytes, parentId: claimed.folderId, exportId: id };
      const progress = async (s: { sessionUri?: string; offset: number }) => { await db.tenant(orgId, (c) => c.query("update drive_exports set session_uri=$3, uploaded_bytes=$4, lease_until=$5 where org_id=$1 and id=$2", [orgId, id, s.sessionUri ?? null, s.offset, new Date(Date.now() + LEASE_MS)])); };
      let fileId: string;
      try { fileId = await cl.upload(() => accessToken(orgId, cl), input, state, progress); }
      catch (err) { if (err instanceof DriveError && err.kind === "AUTH_EXPIRED") { await accessToken(orgId, cl, true); fileId = await cl.upload(() => accessToken(orgId, cl), input, state, progress); } else throw err; }
      await db.tenant(orgId, async (c) => {
        await c.query("update drive_exports set state='DONE', drive_file_id=$3, uploaded_bytes=$4, last_error=null, lease_until=null, session_uri=null, updated_at=now() where org_id=$1 and id=$2", [orgId, id, fileId, payload.bytes.byteLength]);
        await audit(c, orgId, e.created_by, "DRIVE_EXPORT_DONE", "drive_export", id, { kind: e.kind, versionNo: e.version_no, bytes: payload.bytes.byteLength, sha256: hash.slice(0, 16) });
      });
      return "DONE";
    } catch (err) {
      if (err instanceof DriveError) {
        if (err.kind === "AUTH_REVOKED") {
          await db.tenant(orgId, async (c) => { await c.query("update drive_connections set state='AUTH_LOST', last_error='DRIVE_AUTH_REVOKED', updated_at=now() where org_id=$1", [orgId]); await audit(c, orgId, "system", "DRIVE_AUTH_LOST", "drive", orgId); });
          await db.tenant(orgId, (c) => c.query("update drive_exports set state='PENDING', last_error='DRIVE_AUTH_REVOKED', lease_until=null, updated_at=now() where org_id=$1 and id=$2", [orgId, id]));
          return "RETRY";
        }
        if (err.kind === "SESSION_LOST") return fail(err.code, false, 1000, false);
        return fail(err.code, !err.retryable, err.retryAfterMs);
      }
      const code = err instanceof DomainError ? err.code : "DRIVE_INTERNAL";
      return fail(code, !["PACS_UNAVAILABLE", "PACS_TIMEOUT"].includes(code));
    }
  }

  /** Worker tick across tenants: due exports first-in-first-out. Exports of organisations whose Drive is not CONNECTED (disabled, consent withdrawn, auth lost) are never touched. */
  async function driveTick(now = new Date(d.now()), limit = 25): Promise<{ done: number; retry: number; dead: number; skipped: number }> {
    const due = await db.system(async (c) => (await c.query(
      `select e.org_id, e.id from drive_exports e join drive_connections k on k.org_id=e.org_id and k.state='CONNECTED'
       where (e.state in ('PENDING','FAILED') and e.next_attempt_at <= $1) or (e.state='UPLOADING' and e.lease_until < $1) order by e.next_attempt_at limit $2`, [now, limit])).rows);
    const out = { done: 0, retry: 0, dead: 0, skipped: 0 };
    for (const r of due) { const o = await processOne(r.org_id, r.id, now); if (o === "DONE") out.done++; else if (o === "RETRY") out.retry++; else if (o === "DEAD") out.dead++; else out.skipped++; }
    return out;
  }

  return { driveStatus: status, driveConnectStart: connectStart, driveConnectCallback: connectCallback, driveDisable: disable, driveSettings: setSettings,
    driveExportReport: exportReport, driveExportStudy: exportStudy, driveListExports: listExports, driveRetryExport: retryExport, driveTick, driveOnReportReleased: onReportReleased };
}
