import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const catalogue = createRequire(import.meta.url)("@kiorly/contracts/flags/catalogue.json");
import { flagGate } from "@kiorly/engines";
import { DomainError, reconcileStudy, examMachine, sha256, verifySeal, STUDY_DAY_LIMIT } from "@kiorly/radiology-domain";
import type { PacsAdapter, ReportVersion } from "@kiorly/radiology-domain";
import { DicomWebClient, DicomWebPacsAdapter, resolvePacsConnection, validatePacsConfig, buildViewerUrl, buildReportSr, DEFAULT_POLICY, isDicomUid, SECRET_NAME } from "@kiorly/radiology-adapters";
import type { PacsConnectionConfig } from "@kiorly/radiology-adapters";
import { audit, transitionRow } from "./db.ts";
import type { Tx } from "./db.ts";
import { emit } from "./outbox.ts";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import type { Deps } from "./deps.ts";
import { flagBlockedByControlPlane } from "./flag-snapshot-cache.ts";
import { radiologyManifest } from "@kiorly/radiology-domain";

type Row = Record<string, any>;
export const FLAG_PACS = "radiology.pacs.dicomweb";
/**
 * E06 on the shared engine (G-P1-04): the organisation's versioned flag configuration becomes a snapshot evaluated by @kiorly/engines `flagGate`: a launch-locked
 * flag is on only with gate evidence recorded, and a flag whose dependency is off is off. A key the manifest does not declare keeps the configured value.
 */
export async function flagOn(c: Tx, orgId: string, key: string): Promise<boolean> {
  const r = await c.query("select value from config_versions where org_id=$1 and key='flags' order by version desc limit 1", [orgId]);
  const v = (r.rows[0]?.value ?? {}) as { enabled?: string[]; disabled?: string[]; gateEvidence?: Record<string, string> };
  const enabled = v.enabled ?? []; const disabled = v.disabled ?? []; const evidence = v.gateEvidence ?? {};
  const defs = radiologyManifest.featureFlags.map((f) => ({ key: f.key, dependsOn: ((f as { dependsOn?: string[] }).dependsOn ?? []) as readonly string[], launchLocked: !!f.launchLocked, defaultOn: !!f.defaultOn && !f.launchLocked, ...(ORG_SCOPE.get(f.key) ? { orgScope: ORG_SCOPE.get(f.key) } : {}) }));
  if (!defs.some((d) => d.key === key)) return enabled.includes(key) && !flagBlockedByControlPlane(key, false);
  // GA (4 Dec 2026): a default-ON flag (never a launch-locked one) is ON unless the organisation switched it off (flags.disabled); any other flag only when enabled
  // stage-1 last-known-good cache: the control-plane snapshot can only restrict (global/market OFF, gate not satisfied, cold or expired launch-locked); standalone = never blocks
  const orgValue = (d: { key: string; defaultOn: boolean; launchLocked?: boolean }) => ((enabled.includes(d.key) || (d.defaultOn && !disabled.includes(d.key))) && !flagBlockedByControlPlane(d.key, !!d.launchLocked) ? "ON" as const : "OFF" as const);
  const snapshot: flagGate.FlagSnapshot = { product: "kiorly-radiology", version: 1, generatedAt: "1970-01-01T00:00:00.000Z",
    flags: defs.map((d) => ({ key: d.key, launchLocked: d.launchLocked, gateSatisfied: !d.launchLocked || !!evidence[d.key]?.trim(), values: { orgs: { [orgId]: orgValue(d) } } })) };
  // engines 0.13.1: a Radiology centre has no Clinic edition or specialty packs, so a flag the catalogue scopes to editions or packs fails closed here
  return flagGate.isEnabled(snapshot, defs, key, { orgId, packs: [] });
}
/**
 * Feature switch for the world-class features (contracts 1.56.0 catalogue): a flag the manifest marks defaultOn is ON unless the organisation listed it in
 * flags.disabled; launch-locked flags keep the gate (enabled AND gate evidence, as flagOn); anything else is ON only when enabled. Never a safety control (ADR-025).
 */
/** Every manifest flag's effective value for one organisation (what the web and staff apps show or hide). */
export async function effectiveFlags(c: Tx, orgId: string): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {};
  for (const f of radiologyManifest.featureFlags) out[f.key] = await featureOn(c, orgId, f.key);
  return out;
}
export async function featureOn(c: Tx, orgId: string, key: string): Promise<boolean> {
  const def = radiologyManifest.featureFlags.find((f) => f.key === key); if (!def) return false;
  if (def.launchLocked || ORG_SCOPE.has(key)) return flagOn(c, orgId, key);
  const v = ((await c.query("select value from config_versions where org_id=$1 and key='flags' order by version desc limit 1", [orgId])).rows[0]?.value ?? {}) as { enabled?: string[]; disabled?: string[] };
  if (flagBlockedByControlPlane(key, false)) return false; // stage-1 last-known-good cache: a global/market OFF in the control-plane snapshot
  // the default comes from the contracts catalogue (founder defaults, 1.56.0): an unlocked catalogue flag is ON unless the organisation switched it off
  return CATALOGUE_ON.has(key) || def.defaultOn ? !(v.disabled ?? []).includes(key) : (v.enabled ?? []).includes(key);
}
type CatalogueFlag = { key: string; product: string; launchLocked: boolean; orgScope?: { editions?: string[]; packs?: string[] } };
/** Contracts 1.56.0 orgScope per catalogue key (none for kiorly-radiology today); a non-empty scope is passed to flagGate so the flag fails closed. */
const ORG_SCOPE: ReadonlyMap<string, { editions?: string[]; packs?: string[] }> = new Map((catalogue as { flags: CatalogueFlag[] }).flags.filter((f) => f.product === "kiorly-radiology" && ((f.orgScope?.editions?.length ?? 0) + (f.orgScope?.packs?.length ?? 0)) > 0).map((f) => [f.key, f.orgScope!]));
const CATALOGUE_ON: ReadonlySet<string> = new Set((catalogue as { flags: { key: string; product: string; launchLocked: boolean }[] }).flags.filter((f) => f.product === "kiorly-radiology" && !f.launchLocked).map((f) => f.key));
/** Throws FEATURE_DISABLED (403) when the feature is off for the organisation. */
export async function requireFeature(c: Tx, orgId: string, key: string): Promise<void> { if (!(await featureOn(c, orgId, key))) throw new DomainError("FEATURE_DISABLED", `${key} is off for this organisation`); }
export const secretsOf = (d: Deps) => { if (!d.secrets) throw new DomainError("SECRETS_NOT_CONFIGURED", "no secret store is configured (RM_SECRETS_KEY)"); return d.secrets; };
const MAX_ATTEMPTS = 8;
const backoffMs = (attempts: number) => Math.min(30_000 * 2 ** (attempts - 1), 3_600_000);

/** Raw HTTP answer for the DICOMweb proxy (the JSON router recognises it). */
export class RawResponse { readonly status: number; readonly headers: Record<string, string>; readonly body: Buffer; constructor(status: number, headers: Record<string, string>, body: Buffer) { this.status = status; this.headers = headers; this.body = body; } }

export function pacsIntegrationApi(d: Deps, hooks: { issueImageAccess: (p: Principal, examId: string) => Promise<{ token: string; expiresInSeconds: number }> }) {
  const { db } = d;
  const policy = d.pacsPolicy ?? DEFAULT_POLICY;

  async function loadConn(c: Tx, orgId: string): Promise<Row | undefined> { return (await c.query("select * from pacs_connections where org_id=$1", [orgId])).rows[0]; }
  async function clientFor(orgId: string, cfg: PacsConnectionConfig): Promise<DicomWebClient> { return new DicomWebClient(await resolvePacsConnection(orgId, cfg, secretsOf(d), policy), d.pacsLogger); }

  /** Per-tenant PACS: the tenant's DICOMweb archive when it is enabled AND the flag is on; otherwise the deployment default. An enabled-but-broken connection fails closed, it never silently falls back. */
  async function pacsFor(orgId: string): Promise<PacsAdapter> {
    const row = await db.tenant(orgId, async (c) => { const r = await loadConn(c, orgId); return r?.enabled && (await flagOn(c, orgId, FLAG_PACS)) ? r : undefined; });
    if (!row) return d.pacs;
    return new DicomWebPacsAdapter(await clientFor(orgId, row.config as PacsConnectionConfig));
  }

  // ---------- secrets (write-only) ----------
  async function putSecret(p: Principal, name: string, value: string) {
    requirePermission(p, "radiology.admin");
    const ref = await secretsOf(d).put(p.orgId, name, value);
    await db.tenant(p.orgId, (c) => audit(c, p.orgId, p.userId, "SECRET_STORED", "secret", name));
    return { ref };
  }
  async function deleteSecret(p: Principal, name: string) {
    requirePermission(p, "radiology.admin"); if (!SECRET_NAME.test(name)) throw new DomainError("SECRET_REF_INVALID", "bad name");
    await secretsOf(d).delete(p.orgId, `secret://${name}`);
    await db.tenant(p.orgId, (c) => audit(c, p.orgId, p.userId, "SECRET_DELETED", "secret", name));
    return { deleted: true };
  }
  async function listSecrets(p: Principal) { requirePermission(p, "radiology.admin"); return { names: await secretsOf(d).list(p.orgId) }; }

  // ---------- configuration ----------
  async function setConnection(p: Principal, i: { config: PacsConnectionConfig; settings?: { autoAttachReports?: boolean }; enabled: boolean }) {
    requirePermission(p, "radiology.admin");
    validatePacsConfig(i.config, policy, p.orgId);
    if (i.enabled) {
      // refuse to enable what cannot work: every reference must resolve now
      await resolvePacsConnection(p.orgId, i.config, secretsOf(d), policy);
    }
    return db.tenant(p.orgId, async (c) => {
      if (i.enabled && !(await flagOn(c, p.orgId, FLAG_PACS))) throw new DomainError("FEATURE_DISABLED", `${FLAG_PACS} is off for this organisation`);
      const cur = await loadConn(c, p.orgId);
      const version = (cur?.version ?? 0) + 1;
      await c.query("insert into pacs_connections(org_id,config,settings,enabled,version,updated_by) values($1,$2,$3,$4,$5,$6) on conflict (org_id) do update set config=$2, settings=$3, enabled=$4, version=$5, updated_by=$6, updated_at=now(), last_test=null",
        [p.orgId, JSON.stringify(i.config), JSON.stringify({ autoAttachReports: !!i.settings?.autoAttachReports }), i.enabled, version, p.userId]);
      // the audit detail carries the host and auth type only: no path, no references, no secrets
      await audit(c, p.orgId, p.userId, i.enabled ? "PACS_CONFIG_ENABLED" : "PACS_CONFIG_SAVED", "pacs", p.orgId, { host: new URL(i.config.baseUrl).host, auth: i.config.auth.type, tls: !!i.config.tls, version, autoAttach: !!i.settings?.autoAttachReports });
      return { version, enabled: i.enabled };
    });
  }
  async function disableConnection(p: Principal, reason: string) {
    requirePermission(p, "radiology.admin"); if (!reason?.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
    return db.tenant(p.orgId, async (c) => {
      const r = await c.query("update pacs_connections set enabled=false, updated_by=$2, updated_at=now() where org_id=$1 returning version", [p.orgId, p.userId]);
      if (!r.rowCount) throw new DomainError("NOT_FOUND", "no PACS connection");
      await c.query("update pacs_attachments set state='CANCELLED', updated_at=now() where org_id=$1 and state in ('PENDING','FAILED')", [p.orgId]);
      await audit(c, p.orgId, p.userId, "PACS_CONFIG_DISABLED", "pacs", p.orgId, { reason });
      return { enabled: false };
    });
  }
  async function getConnection(p: Principal) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      const r = await loadConn(c, p.orgId); const flag = await flagOn(c, p.orgId, FLAG_PACS);
      const pending = (await c.query("select state, count(*)::int n from pacs_attachments where org_id=$1 group by state", [p.orgId])).rows;
      return { flagOn: flag, configured: !!r, enabled: !!r?.enabled, version: r?.version ?? 0, config: r?.config ?? null, settings: r?.settings ?? {}, lastTest: r?.last_test ?? null, updatedAt: r?.updated_at ?? null, attachments: Object.fromEntries(pending.map((x) => [x.state, x.n])) };
    });
  }
  async function testConnection(p: Principal) {
    requirePermission(p, "radiology.admin");
    const row = await db.tenant(p.orgId, (c) => loadConn(c, p.orgId)); if (!row) throw new DomainError("NOT_FOUND", "no PACS connection");
    let result: { ok: boolean; code?: string; ms?: number };
    try { const client = await clientFor(p.orgId, row.config); const r = await client.ping(); result = { ok: true, ms: r.ms }; }
    catch (e) { result = { ok: false, code: e instanceof DomainError ? e.code : "PACS_UNAVAILABLE" }; }
    await db.tenant(p.orgId, async (c) => { await c.query("update pacs_connections set last_test=$2 where org_id=$1", [p.orgId, JSON.stringify({ ...result, at: d.now() })]); await audit(c, p.orgId, p.userId, "PACS_TESTED", "pacs", p.orgId, { ok: result.ok, code: result.code ?? "OK" }); });
    return result;
  }

  // ---------- study link, sync, viewer ----------
  async function loadExam(c: Tx, p: Principal, examId: string, perm: string): Promise<Row> {
    const e = (await c.query("select * from exams where id=$1", [examId])).rows[0]; if (!e) throw new DomainError("NOT_FOUND", "exam");
    requirePermission(p, perm, e.department_id); return e;
  }
  async function studyLink(p: Principal, examId: string) {
    requirePermission(p, "radiology.images.view");
    const { ex, st, conn } = await db.tenant(p.orgId, async (c) => {
      const ex = await loadExam(c, p, examId, "radiology.images.view");
      return { ex, st: (await c.query("select study_instance_uid, instance_count, reconciliation from study_refs where exam_id=$1", [examId])).rows[0], conn: await loadConn(c, p.orgId) };
    });
    const out: Record<string, unknown> = { examId, studyInstanceUid: st?.study_instance_uid ?? null, reconciliation: st?.reconciliation ?? null, instanceCount: st?.instance_count ?? 0, viewerConfigured: !!conn?.config?.viewer, live: null };
    if (st && conn?.enabled) {
      try { const found = await (await pacsFor(p.orgId)).findStudiesByAccession(ex.accession); const s = found.find((x) => x.studyInstanceUid === st.study_instance_uid); out.live = s ? { ok: true, seriesCount: s.seriesCount, instanceCount: s.instanceCount } : { ok: false, code: "STUDY_NOT_IN_ARCHIVE" }; }
      catch (e) { out.live = { ok: false, code: e instanceof DomainError ? e.code : "PACS_UNAVAILABLE" }; }
    }
    return out;
  }

  /** Pull path: the modality sent the images to the archive over DICOM; Kiorly finds the study by accession, reconciles patient and accession, and links it to the exam. */
  async function syncStudy(p: Principal, examId: string) {
    requirePermission(p, "radiology.acquire");
    const ex = await db.tenant(p.orgId, async (c) => { if (!(await flagOn(c, p.orgId, FLAG_PACS))) throw new DomainError("FEATURE_DISABLED", `${FLAG_PACS} is off`); return loadExam(c, p, examId, "radiology.acquire"); });
    return syncCore(p, examId, ex, true);
  }
  /**
   * Shared by the staff action and the background index (`pacsIndexTick`). `markOutage`: a staff sync records an archive outage on the exam (TRANSFER_FAILED);
   * the background poll never changes clinical state on an outage, it only counts it and tries again next round.
   */
  async function syncCore(p: Principal, examId: string, ex: Row, markOutage: boolean) {
    const now = d.now();
    const load = (c: Tx) => p.role === "SERVICE" ? c.query("select * from exams where id=$1", [examId]).then((r) => r.rows[0] as Row) : loadExam(c, p, examId, "radiology.acquire");
    const pacs = await pacsFor(p.orgId);
    let found;
    try { found = await pacs.findStudiesByAccession(ex.accession); }
    catch (e) {
      if (markOutage && ["PACS_UNAVAILABLE", "PACS_TIMEOUT"].includes((e as DomainError).code)) await db.tenant(p.orgId, async (c) => { await transitionRow(c, "exams", examMachine, examId, "transfer_failed", { key: `tf:${examId}:${ex.state_version}`, actor: p.userId, at: now }).catch(() => undefined); await audit(c, p.orgId, p.userId, "TRANSFER_FAILED", "exam", examId, { code: (e as DomainError).code }); });
      throw e;
    }
    if (!found.length) return { outcome: "NO_STUDY_YET", state: ex.state };
    const rejected = await db.tenant(p.orgId, (c) => rejectedStudies(c, examId));
    found = found.filter((s) => !rejected.has(s.studyInstanceUid));
    if (!found.length) return { outcome: "NO_STUDY_YET", state: ex.state };
    const outcome = reconcileStudy({ accessionNumber: ex.accession, patientKey: ex.patient_key }, found.map((s) => ({ ...s, patientKey: s.patientKey === "UNKNOWN" ? ex.patient_key : s.patientKey })));
    const chosen = found.find((s) => s.accessionNumber === ex.accession) ?? found[0]!;
    return db.tenant(p.orgId, async (c) => {
      const cur = await load(c);
      await c.query("insert into study_refs(org_id,exam_id,study_instance_uid,accession,instance_count,reconciliation) values($1,$2,$3,$4,$5,$6) on conflict (org_id,study_instance_uid) do update set instance_count=excluded.instance_count, reconciliation=excluded.reconciliation where study_refs.exam_id=excluded.exam_id", [p.orgId, examId, chosen.studyInstanceUid, ex.accession, chosen.instanceCount, outcome]);
      if (outcome !== "MATCHED") {
        if (cur.state === "ACQUIRED") await transitionRow(c, "exams", examMachine, examId, "study_mismatch", { key: `sm:${examId}:${cur.state_version}:${outcome}`, actor: p.userId, at: now });
        await audit(c, p.orgId, p.userId, "STUDY_RECONCILIATION_FAILED", "exam", examId, { outcome, source: "pacs-sync" });
        return { outcome, state: "STUDY_HOLD" };
      }
      let state = cur.state;
      // the archive was corrected after a hold: release the hold, then continue as for a first match
      if (cur.state === "STUDY_HOLD") state = (await transitionRow(c, "exams", examMachine, examId, "resolve_study", { key: `rs:${examId}:${cur.state_version}`, actor: p.userId, at: now })).tracked.state;
      if (state === "ACQUIRED") { state = (await transitionRow(c, "exams", examMachine, examId, "images_received", { key: `ir:${examId}:${cur.state_version}`, actor: p.userId, at: now })).tracked.state; await emit(c, p.orgId, "ImagingStudyReceived", { examId, studyInstanceUidHash: sha256(chosen.studyInstanceUid), instanceCount: chosen.instanceCount }, `ImagingStudyReceived:${examId}`, now); }
      await audit(c, p.orgId, p.userId, "STUDY_LINKED_FROM_PACS", "exam", examId, { instances: chosen.instanceCount });
      return { outcome, state, instanceCount: chosen.instanceCount };
    });
  }

  async function rejectedStudies(c: Tx, examId: string): Promise<Set<string>> {
    return new Set((await c.query("select study_instance_uid from study_refs where exam_id=$1 and reconciliation='REJECTED'", [examId])).rows.map((r) => r.study_instance_uid as string));
  }

  // ---------- study reconciliation: held and unmatched studies ----------
  /** Examinations whose study was held, in the departments the person may work. */
  async function heldStudies(p: Principal) {
    requirePermission(p, "radiology.acquire");
    return db.tenant(p.orgId, async (c) => (await c.query(`select e.id exam_id, e.accession, e.modality, e.department_id, pt.full_name patient_name,
        (select a.detail->>'outcome' from audit_log a where a.org_id=e.org_id and a.entity='exam' and a.entity_id=e.id and a.action='STUDY_RECONCILIATION_FAILED' order by a.id desc limit 1) outcome
      from exams e join patients pt on pt.org_id=e.org_id and pt.patient_key=e.patient_key where e.state='STUDY_HOLD' order by e.accession limit 200`)).rows
      .filter((r) => p.departmentIds === "*" || p.departmentIds.includes(r.department_id as string))
      .map((r) => ({ examId: r.exam_id, accession: r.accession, modality: r.modality, patientName: r.patient_name, outcome: r.outcome })));
  }
  /** What the archive holds under this examination's accession, so a person can see why it was held. */
  async function studyCandidates(p: Principal, examId: string) {
    requirePermission(p, "radiology.acquire");
    const { ex, rejected } = await db.tenant(p.orgId, async (c) => ({ ex: await loadExam(c, p, examId, "radiology.acquire"), rejected: await rejectedStudies(c, examId) }));
    const found = await (await pacsFor(p.orgId)).findStudiesByAccession(ex.accession);
    return { examId, accession: ex.accession, state: ex.state, expectedPatientKey: ex.patient_key,
      studies: found.map((s) => ({ studyInstanceUid: s.studyInstanceUid, patientKey: s.patientKey, patientMatches: s.patientKey === ex.patient_key || s.patientKey === "UNKNOWN", modality: s.modality, instanceCount: s.instanceCount, rejected: rejected.has(s.studyInstanceUid) })) };
  }
  /**
   * Sets one study of a held examination aside (wrong patient, duplicate send). The study is never attached to another examination here and a mismatched study is
   * never accepted by hand: the correct one has to match on accession and patient, from the archive.
   */
  async function rejectStudy(p: Principal, examId: string, i: { studyInstanceUid?: string; reason?: string }) {
    requirePermission(p, "radiology.acquire");
    const uid = String(i.studyInstanceUid ?? ""), reason = String(i.reason ?? "").trim();
    if (!isDicomUid(uid)) throw new DomainError("INVALID_INPUT", "studyInstanceUid");
    if (reason.length < 3) throw new DomainError("REASON_REQUIRED", "say why this study is set aside");
    const ex = await db.tenant(p.orgId, (c) => loadExam(c, p, examId, "radiology.acquire"));
    const known = (await (await pacsFor(p.orgId)).findStudiesByAccession(ex.accession)).some((s) => s.studyInstanceUid === uid);
    await db.tenant(p.orgId, async (c) => {
      const cur = (await c.query("select * from exams where id=$1 for update", [examId])).rows[0] as Row;
      if (cur.state !== "STUDY_HOLD") throw new DomainError("STUDY_NOT_ON_HOLD", "only a study of an examination on hold can be set aside");
      const row = (await c.query("select exam_id from study_refs where org_id=$1 and study_instance_uid=$2", [p.orgId, uid])).rows[0];
      if (row ? row.exam_id !== examId : !known) throw new DomainError("NOT_FOUND", "that study is not one of this examination's studies");
      await c.query("insert into study_refs(org_id,exam_id,study_instance_uid,accession,instance_count,reconciliation) values($1,$2,$3,$4,0,'REJECTED') on conflict (org_id,study_instance_uid) do update set reconciliation='REJECTED' where study_refs.exam_id=excluded.exam_id", [p.orgId, examId, uid, ex.accession]);
      await transitionRow(c, "exams", examMachine, examId, "resolve_study", { key: `rs:${examId}:${cur.state_version}`, actor: p.userId, at: d.now() });
      await audit(c, p.orgId, p.userId, "STUDY_REJECTED", "exam", examId, { studyUidHash: sha256(uid).slice(0, 16), reason });
    });
    const fresh = await db.tenant(p.orgId, (c) => loadExam(c, p, examId, "radiology.acquire"));
    return { rejected: true, ...(await syncCore(p, examId, fresh, false) as Record<string, unknown>) };
  }
  /** Studies in the archive for one day whose accession number is no examination of this centre: images without an order. Read only; they are fixed at the source. */
  async function unmatchedStudies(p: Principal, q: { date?: string }) {
    requirePermission(p, "radiology.acquire");
    const date = String(q.date ?? d.now().slice(0, 10));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new DomainError("DATE_INVALID", "date must be YYYY-MM-DD");
    // an image with no order carries nothing that says whose it is, so it is listed only from an archive this centre alone is connected to
    const dedicated = (await db.system((c) => c.query(`select 1 from pacs_connections m where m.org_id=$1 and m.enabled and not exists
      (select 1 from pacs_connections o where o.org_id<>m.org_id and o.enabled and lower(rtrim(o.config->>'baseUrl','/'))=lower(rtrim(m.config->>'baseUrl','/')))`, [p.orgId]))).rows.length > 0
      && await db.tenant(p.orgId, (c) => flagOn(c, p.orgId, FLAG_PACS));
    if (!dedicated) return { date, supported: false, truncated: false, studies: [] };
    const pacs = await pacsFor(p.orgId);
    if (!pacs.findStudiesByDate) return { date, supported: false, truncated: false, studies: [] };
    const found = await pacs.findStudiesByDate(date);
    const known = await db.tenant(p.orgId, async (c) => new Set((await c.query("select accession from exams where accession = any($1)", [found.map((s) => s.accessionNumber)])).rows.map((r) => r.accession as string)));
    return { date, supported: true, truncated: found.length >= STUDY_DAY_LIMIT, studies: found.filter((s) => !known.has(s.accessionNumber)).map((s) => ({ studyInstanceUid: s.studyInstanceUid, accessionNumber: s.accessionNumber || null, patientKey: s.patientKey, modality: s.modality, instanceCount: s.instanceCount, studyDate: s.studyDate })) };
  }

  /**
   * Background index (ADR-105): modalities C-STORE into the archive on their own; this finds those studies by accession (QIDO-RS) for examinations that are
   * ACQUIRED and not yet linked, reconciles patient and accession exactly like the staff action, and links them. Only organisations with the flag on and an
   * enabled connection; at most `limit` exams per round; an archive outage is counted, never written onto the exam.
   */
  async function pacsIndexTick(limit = 50): Promise<{ checked: number; linked: number; held: number; waiting: number; errors: number }> {
    const out = { checked: 0, linked: 0, held: 0, waiting: 0, errors: 0 };
    const orgs = (await db.system((c) => c.query("select org_id from pacs_connections where enabled"))).rows.map((r) => r.org_id as string);
    for (const orgId of orgs) {
      const exams = await db.tenant(orgId, async (c) => (await flagOn(c, orgId, FLAG_PACS)) ? (await c.query("select e.* from exams e where e.state='ACQUIRED' and not exists (select 1 from study_refs s where s.exam_id=e.id) order by e.id limit $1", [limit])).rows : []);
      const sys: Principal = { userId: "system:pacs-index", orgId, role: "SERVICE", permissions: ["radiology.acquire"], departmentIds: "*" } as Principal;
      for (const ex of exams) {
        out.checked++;
        try {
          const r = await syncCore(sys, ex.id as string, ex, false) as { outcome: string };
          if (r.outcome === "MATCHED") out.linked++; else if (r.outcome === "NO_STUDY_YET") out.waiting++; else out.held++;
        } catch (e) { out.errors++; d.pacsLogger?.event("pacs.error", { op: "index", code: e instanceof DomainError ? e.code : "ERROR", ms: 0 }); }
      }
    }
    return out;
  }

  async function viewerLaunch(p: Principal, examId: string) {
    requirePermission(p, "radiology.images.view");
    const conn = await db.tenant(p.orgId, async (c) => { if (!(await flagOn(c, p.orgId, FLAG_PACS))) throw new DomainError("FEATURE_DISABLED", `${FLAG_PACS} is off`); return loadConn(c, p.orgId); });
    const tpl = (conn?.config as PacsConnectionConfig | undefined)?.viewer?.urlTemplate;
    if (!conn?.enabled || !tpl) throw new DomainError("VIEWER_NOT_CONFIGURED", "no viewer is configured for this organisation");
    const access = await hooks.issueImageAccess(p, examId); // requires a reconciled study; audited there
    const studyUid = await db.tenant(p.orgId, async (c) => (await c.query("select study_instance_uid from study_refs where exam_id=$1 and reconciliation='MATCHED'", [examId])).rows[0]?.study_instance_uid as string);
    await db.tenant(p.orgId, (c) => audit(c, p.orgId, p.userId, "VIEWER_LAUNCHED", "exam", examId, { studyUidHash: sha256(studyUid).slice(0, 16) }));
    return { url: buildViewerUrl(tpl, studyUid, access.token), dicomwebRoot: `${d.publicBaseUrl ?? ""}/v1/dicomweb`, expiresInSeconds: access.expiresInSeconds, notForDiagnosticUse: true };
  }

  /** Verifies a short-lived image token (issued by `issueImageAccess`) and returns what it authorises. */
  function readImageToken(token: string | undefined): { orgId: string; userId: string; studyUid: string } {
    const [body, mac] = (token ?? "").split("."); if (!body || !mac) throw new DomainError("UNAUTHENTICATED", "image token required");
    const exp = createHmac("sha256", d.imageSecret).update(body).digest("base64url");
    if (exp.length !== mac.length || !timingSafeEqual(Buffer.from(exp), Buffer.from(mac))) throw new DomainError("UNAUTHENTICATED", "invalid image token");
    const c = JSON.parse(Buffer.from(body, "base64url").toString()) as { o: string; u: string; s: string; exp: number };
    if (!(c.exp > Date.parse(d.now()))) throw new DomainError("UNAUTHENTICATED", "image token expired");
    return { orgId: c.o, userId: c.u, studyUid: c.s };
  }
  const PROXY_PATH = /^\/studies\/([0-9.]+)(\/(metadata|series(\/[0-9.]+(\/(metadata|instances(\/[0-9.]+(\/(metadata|rendered|thumbnail|frames\/[0-9,]+(\/rendered)?))?)?))?)?))?$/;
  /** Read-only DICOMweb proxy for the browser viewer. Only the study the token names; credentials stay on the server; no write verbs. */
  async function proxyDicomweb(token: string | undefined, method: string, path: string, query: URLSearchParams, accept?: string): Promise<RawResponse> {
    if (method !== "GET") throw new DomainError("FORBIDDEN", "the viewer proxy is read-only");
    const t = readImageToken(token);
    const m = PROXY_PATH.exec(path); if (!m || m[1] !== t.studyUid || !isDicomUid(m[1]!)) throw new DomainError("FORBIDDEN", "this token does not cover that study");
    const row = await db.tenant(t.orgId, async (c) => (await flagOn(c, t.orgId, FLAG_PACS)) ? loadConn(c, t.orgId) : undefined);
    if (!row?.enabled) throw new DomainError("FEATURE_DISABLED", "PACS integration is off");
    // every viewing session is audited once: the first request made with this token writes IMAGE_VIEWED (hashes only), later frames of the same session do not
    await db.tenant(t.orgId, async (c) => {
      const ins = await c.query("insert into image_views(org_id, token_hash, user_id, study_hash, first_at) values($1,$2,$3,$4,$5) on conflict do nothing", [t.orgId, sha256(token!), t.userId, sha256(t.studyUid).slice(0, 16), d.now()]);
      if (ins.rowCount) await audit(c, t.orgId, t.userId, "IMAGE_VIEWED", "study", sha256(t.studyUid).slice(0, 16), { via: "dicomweb-proxy" });
    });
    const resolved = await resolvePacsConnection(t.orgId, row.config, secretsOf(d), policy);
    const client = new DicomWebClient(resolved, d.pacsLogger);
    const allowed = new Set(["limit", "offset", "includefield", "viewport", "quality", "SOPInstanceUID", "SeriesInstanceUID", "Modality"]);
    const q: [string, string][] = []; for (const [k, v] of query) if (allowed.has(k)) q.push([k, v]);
    const r = await client.passthrough(path, q, accept);
    return new RawResponse(r.status, { "content-type": String(r.headers["content-type"] ?? "application/octet-stream"), "cache-control": "no-store" }, r.body);
  }

  // ---------- report attach-back ----------
  function attachmentRow(r: Row) { return { id: r.id as string, reportId: r.report_id as string, versionNo: r.version_no as number, state: r.state as string, attempts: r.attempts as number, lastError: (r.last_error ?? null) as string | null, sopInstanceUidHash: r.sop_instance_uid ? sha256(r.sop_instance_uid).slice(0, 16) : null }; }

  /** Queue (idempotent per report version) and try once now. A failure leaves a FAILED row that the worker retries with backoff, then dead-letters. */
  async function attachReport(p: Principal, reportId: string) {
    requirePermission(p, "radiology.release");
    const { version } = await db.tenant(p.orgId, async (c) => {
      if (!(await flagOn(c, p.orgId, FLAG_PACS))) throw new DomainError("FEATURE_DISABLED", `${FLAG_PACS} is off`);
      const rep = (await c.query("select r.*, e.department_id from reports r join exams e on e.id=r.exam_id where r.id=$1", [reportId])).rows[0]; if (!rep) throw new DomainError("NOT_FOUND", "report");
      requirePermission(p, "radiology.release", rep.department_id);
      const v = (await c.query("select data from report_versions where report_id=$1 and state='RELEASED' order by version_no desc limit 1", [reportId])).rows[0]?.data as ReportVersion | undefined;
      if (!v) throw new DomainError("REPORT_NOT_RELEASED", "only a released report version is attached to the archive");
      await c.query("insert into pacs_attachments(id,org_id,report_id,version_no,exam_id,created_by) values($1,$2,$3,$4,$5,$6) on conflict (org_id,report_id,version_no) do nothing", [randomUUID(), p.orgId, reportId, v.versionNo, rep.exam_id, p.userId]);
      return { version: v };
    });
    return runAttachment(p.orgId, p.userId, reportId, version.versionNo);
  }

  async function runAttachment(orgId: string, actor: string, reportId: string, versionNo: number) {
    const claimed = await db.tenant(orgId, async (c) => {
      const r = (await c.query("select * from pacs_attachments where org_id=$1 and report_id=$2 and version_no=$3 for update", [orgId, reportId, versionNo])).rows[0] as Row | undefined;
      if (!r) throw new DomainError("NOT_FOUND", "attachment");
      return r;
    });
    if (claimed.state === "DONE") return { ...attachmentRow(claimed), replayed: true };
    if (claimed.state === "CANCELLED" || claimed.state === "DEAD") return attachmentRow(claimed);
    try {
      const { sop, studyUid } = await db.tenant(orgId, async (c) => {
        const ex = (await c.query("select * from exams where id=$1", [claimed.exam_id])).rows[0] as Row;
        const st = (await c.query("select study_instance_uid from study_refs where exam_id=$1 and reconciliation='MATCHED'", [claimed.exam_id])).rows[0];
        if (!st) throw new DomainError("NO_STUDY", "no reconciled study to attach the report to");
        const v = (await c.query("select data from report_versions where report_id=$1 and version_no=$2", [reportId, versionNo])).rows[0].data as ReportVersion;
        if (v.state.state !== "RELEASED" || !verifySeal(v)) throw new DomainError("REPORT_NOT_RELEASED", "released and sealed versions only");
        const row = await loadConn(c, orgId); if (!row?.enabled) throw new DomainError("PACS_CONFIG", "PACS integration is not enabled");
        return { sop: { v, ex, cfg: row.config as PacsConnectionConfig }, studyUid: st.study_instance_uid as string };
      });
      const client = await clientFor(orgId, sop.cfg);
      const ident = await client.studyIdentity(studyUid);
      if (!ident) throw new DomainError("PACS_NOT_FOUND", "the study is not in the archive");
      if (ident.accessionNumber !== sop.ex.accession) throw new DomainError("STUDY_ASSOCIATION_MISMATCH", "archive accession differs from the examination");
      const sr = buildReportSr(ident, { reportId, versionNo, releasedAt: d.now(), verified: true, technique: sop.v.content.technique, findings: sop.v.content.findings, impression: sop.v.content.impression, sealSha256: sop.v.seal?.contentHash });
      const r = await client.store([sr.bytes], studyUid);
      if (r.failed || !r.stored) throw new DomainError("PACS_REJECTED", "archive did not accept the report object");
      await db.tenant(orgId, async (c) => {
        await c.query("update pacs_attachments set state='DONE', attempts=attempts+1, last_error=null, study_instance_uid=$4, sop_instance_uid=$5, updated_at=now() where org_id=$1 and report_id=$2 and version_no=$3", [orgId, reportId, versionNo, studyUid, sr.sopInstanceUid]);
        await audit(c, orgId, actor, "PACS_REPORT_ATTACHED", "report", reportId, { versionNo, sopUidHash: sha256(sr.sopInstanceUid).slice(0, 16) });
      });
    } catch (e) {
      const code = e instanceof DomainError ? e.code : "PACS_UNAVAILABLE";
      const retryable = ["PACS_UNAVAILABLE", "PACS_TIMEOUT"].includes(code);
      const row = await db.tenant(orgId, async (c) => {
        const attempts = (claimed.attempts as number) + 1; const dead = !retryable || attempts >= MAX_ATTEMPTS;
        const r = await c.query("update pacs_attachments set state=$4, attempts=$5, last_error=$6, next_attempt_at=$7, updated_at=now() where org_id=$1 and report_id=$2 and version_no=$3 returning *", [orgId, reportId, versionNo, dead ? "DEAD" : "FAILED", attempts, code, new Date(Date.parse(d.now()) + backoffMs(attempts))]);
        await audit(c, orgId, actor, dead ? "PACS_ATTACH_DEAD" : "PACS_ATTACH_FAILED", "report", reportId, { versionNo, code, attempts });
        return r.rows[0] as Row;
      });
      return attachmentRow(row);
    }
    return attachmentRow(await db.tenant(orgId, async (c) => (await c.query("select * from pacs_attachments where org_id=$1 and report_id=$2 and version_no=$3", [orgId, reportId, versionNo])).rows[0] as Row));
  }

  async function retryAttachment(p: Principal, reportId: string, versionNo: number) {
    requirePermission(p, "radiology.admin");
    await db.tenant(p.orgId, async (c) => {
      const r = await c.query("update pacs_attachments set state='PENDING', attempts=0, next_attempt_at=now(), last_error=null, updated_at=now() where org_id=$1 and report_id=$2 and version_no=$3 and state in ('DEAD','FAILED')", [p.orgId, reportId, versionNo]);
      if (!r.rowCount) throw new DomainError("INVALID_TRANSITION", "only failed or dead-lettered attachments can be retried");
      await audit(c, p.orgId, p.userId, "PACS_ATTACH_REQUEUED", "report", reportId, { versionNo });
    });
    return runAttachment(p.orgId, p.userId, reportId, versionNo);
  }
  async function listAttachments(p: Principal) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => (await c.query("select * from pacs_attachments where org_id=$1 order by created_at desc limit 100", [p.orgId])).rows.map(attachmentRow));
  }

  /** Worker tick: retries FAILED/PENDING attachments that are due (backoff), across tenants. */
  async function pacsTick(now = new Date(d.now())): Promise<{ attempted: number; done: number }> {
    const due = await db.system(async (c) => (await c.query("select org_id, report_id, version_no, created_by from pacs_attachments where state in ('PENDING','FAILED') and next_attempt_at <= $1 order by next_attempt_at limit 50", [now])).rows);
    let done = 0;
    for (const r of due) { const out = await runAttachment(r.org_id, r.created_by, r.report_id, r.version_no).catch(() => null); if (out?.state === "DONE") done++; }
    return { attempted: due.length, done };
  }

  /** Release hook: when the tenant opted in, queue the attach-back in the same transaction (no network inside it). */
  async function onReportReleased(c: Tx, p: Principal, r: { reportId: string; versionNo: number; examId: string }) {
    const conn = await loadConn(c, p.orgId);
    if (!conn?.enabled || !conn.settings?.autoAttachReports || !(await flagOn(c, p.orgId, FLAG_PACS))) return;
    await c.query("insert into pacs_attachments(id,org_id,report_id,version_no,exam_id,created_by) values($1,$2,$3,$4,$5,$6) on conflict (org_id,report_id,version_no) do nothing", [randomUUID(), p.orgId, r.reportId, r.versionNo, r.examId, p.userId]);
    await audit(c, p.orgId, p.userId, "PACS_ATTACH_QUEUED", "report", r.reportId, { versionNo: r.versionNo });
  }

  return { pacsFor, pacsIndexTick, onReportReleased, putSecret, deleteSecret, listSecrets, setPacsConnection: setConnection, disablePacsConnection: disableConnection, getPacsConnection: getConnection, testPacsConnection: testConnection,
    heldStudies, studyCandidates, rejectStudy, unmatchedStudies, studyLink, syncStudy, viewerLaunch, proxyDicomweb, attachReportToPacs: attachReport, retryPacsAttachment: retryAttachment, listPacsAttachments: listAttachments, pacsTick };
}
