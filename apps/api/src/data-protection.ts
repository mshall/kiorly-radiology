import { randomUUID } from "node:crypto";
import { dataProtection } from "@kiorly/engines";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { featureOn } from "./pacs-integration.ts";
import { getConfig } from "./setup.ts";

/**
 * S19 data-protection operations (Radiology side) on @kiorly/engines `dataProtection` (Egypt PDPL first):
 * - Data-subject requests: received with a deadline from the centre's policy (config dsr_policy, counsel's figures; until it is set a cautious 30 days
 *   is used and the request says so, policySource DEFAULT_UNVERIFIED); identity verified before anything is released; one extension with a reason;
 *   refusal or partial fulfilment gives a reason per withheld record type; overdue requests listed.
 * - Access / portability export: the patient's own records (demographics, bookings, released reports, form submissions) as JSON parts with SHA-256 and a
 *   manifest hash, only after identity verification.
 * - Erasure: the engine's plan (what can be erased, what must be kept and why: a legal hold or a counsel-approved retention period still running; without
 *   an approved period everything is kept). The plan is recorded; deleting clinical records is never automatic here.
 * - Legal holds always win; retention periods come only from config retention_rules approved by counsel (none ship).
 * The request screens are behind radiology.data_requests (ON); holds and the retention rule are compliance, never a flag.
 */
const KINDS: dataProtection.DsrKind[] = ["ACCESS", "PORTABILITY", "CORRECTION", "ERASURE", "OBJECTION"];
const DEFAULT_POLICY: dataProtection.DsrPolicy = { market: "EG", responseDays: 30, extensionDays: 30 };
const engineErr = (e: unknown): never => { throw new DomainError((e as { code?: string }).code && /^[A-Z_]+$/.test((e as { code: string }).code) ? (e as { code: string }).code : "INVALID_TRANSITION", (e as Error).message); };
const asDay = (v: unknown) => (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}` : String(v).slice(0, 10));
const rowToRequest = (r: Record<string, any>, orgId: string): dataProtection.DataRequest => ({ requestId: r.id, orgRef: orgId, subjectRef: r.patient_key, kind: r.kind, state: r.state, receivedAt: new Date(r.received_at).toISOString(),
  dueOn: asDay(r.due_on), extended: !!r.extended, ...(r.identity_method ? { identityMethod: r.identity_method } : {}), ...(r.outcome ? { outcome: r.outcome } : {}), history: r.history });

export function dataProtectionApi(d: Deps) {
  const { db } = d;
  async function policy(c: Tx, orgId: string) { const p = await getConfig<dataProtection.DsrPolicy | null>(c, orgId, "dsr_policy", null); return p ? { policy: p, source: "CENTRE_POLICY" } : { policy: DEFAULT_POLICY, source: "DEFAULT_UNVERIFIED" }; }
  async function gate(c: Tx, orgId: string) { if (!(await featureOn(c, orgId, "radiology.data_requests"))) throw new DomainError("FEATURE_DISABLED", "radiology.data_requests is off for this organisation"); }
  async function save(c: Tx, orgId: string, r: dataProtection.DataRequest) {
    await c.query("update data_requests set state=$3, due_on=$4, extended=$5, identity_method=$6, outcome=$7, history=$8 where org_id=$1 and id=$2", [orgId, r.requestId, r.state, r.dueOn, r.extended, r.identityMethod ?? null, r.outcome ? JSON.stringify(r.outcome) : null, JSON.stringify(r.history)]);
  }
  const view = (r: dataProtection.DataRequest, source: string, now: string) => ({ ...r, overdue: dataProtection.isOverdue(r, now.slice(0, 10)), policySource: source });

  async function receiveDataRequest(p: Principal, i: { patientKey?: unknown; kind?: unknown }) {
    requirePermission(p, "radiology.admin"); const now = d.now();
    if (typeof i.patientKey !== "string") throw new DomainError("INVALID_INPUT", "patientKey is required");
    if (!KINDS.includes(i.kind as dataProtection.DsrKind)) throw new DomainError("INVALID_INPUT", `kind must be one of ${KINDS.join(", ")}`);
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      if (!(await c.query("select 1 from patients where patient_key=$1", [i.patientKey])).rowCount) throw new DomainError("NOT_FOUND", "patient");
      const pol = await policy(c, p.orgId);
      const r = dataProtection.receiveRequest({ requestId: `dsr_${randomUUID().slice(0, 12)}`, orgRef: p.orgId, subjectRef: i.patientKey as string, kind: i.kind as dataProtection.DsrKind, receivedAt: now, byRef: p.userId }, pol.policy);
      await c.query("insert into data_requests(org_id,id,patient_key,kind,state,received_at,due_on,history,policy_source) values($1,$2,$3,$4,$5,$6,$7,$8,$9)", [p.orgId, r.requestId, r.subjectRef, r.kind, r.state, r.receivedAt, r.dueOn, JSON.stringify(r.history), pol.source]);
      await audit(c, p.orgId, p.userId, "DSR_RECEIVED", "data_request", r.requestId, { kind: r.kind, dueOn: r.dueOn, policySource: pol.source });
      return view(r, pol.source, now);
    });
  }
  async function moveDataRequest(p: Principal, id: string, i: { to?: unknown; identityMethod?: unknown; note?: unknown; outcome?: unknown; extendReason?: unknown }) {
    requirePermission(p, "radiology.admin"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const row = (await c.query("select * from data_requests where org_id=$1 and id=$2 for update", [p.orgId, id])).rows[0]; if (!row) throw new DomainError("NOT_FOUND", "data request");
      let r = rowToRequest(row, p.orgId);
      try {
        if (typeof i.extendReason === "string") r = dataProtection.extend(r, (await policy(c, p.orgId)).policy, now, p.userId, i.extendReason);
        else r = dataProtection.moveRequest(r, i.to as dataProtection.DsrState, now, p.userId, { ...(typeof i.identityMethod === "string" ? { identityMethod: i.identityMethod } : {}), ...(typeof i.note === "string" ? { note: i.note } : {}), ...(i.outcome ? { outcome: i.outcome as never } : {}) });
      } catch (e) { engineErr(e); }
      await save(c, p.orgId, r);
      await audit(c, p.orgId, p.userId, "DSR_MOVED", "data_request", id, { state: r.state, extended: r.extended });
      return view(r, row.policy_source, now);
    });
  }
  async function listDataRequests(p: Principal) {
    requirePermission(p, "radiology.admin"); const now = d.now();
    return db.tenant(p.orgId, async (c) => { await gate(c, p.orgId); return { requests: (await c.query("select * from data_requests where org_id=$1 order by due_on, received_at limit 500", [p.orgId])).rows.map((r) => view(rowToRequest(r, p.orgId), r.policy_source, now)) }; });
  }
  /** Access / portability: the patient's own records as JSON parts with SHA-256 and a manifest hash. Only once identity is verified (IN_PROGRESS). */
  async function dataRequestExport(p: Principal, id: string) {
    requirePermission(p, "radiology.admin"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const row = (await c.query("select * from data_requests where org_id=$1 and id=$2", [p.orgId, id])).rows[0]; if (!row) throw new DomainError("NOT_FOUND", "data request");
      if (!["ACCESS", "PORTABILITY"].includes(row.kind)) throw new DomainError("INVALID_INPUT", "only an access or portability request has an export");
      if (row.state !== "IN_PROGRESS") throw new DomainError("IDENTITY_NOT_VERIFIED", "verify the requester's identity and start the request first");
      const key = row.patient_key as string;
      const pat = (await c.query("select patient_key, full_name, dob, created_at from patients where patient_key=$1", [key])).rows[0];
      const bookings = (await c.query("select id, modality, state, starts_at, ends_at, created_at from bookings where patient_key=$1 order by created_at", [key])).rows;
      // the latest final (signed or released) version of each report: drafts are not part of the record yet
      const reports = (await c.query(`select r.id, e.accession, e.modality, v.state, v.data->'content' content, v.data->'seal' seal from exams e join reports r on r.exam_id=e.id
        join lateral (select state, data from report_versions where report_id=r.id and state in ('SIGNED','RELEASED','SUPERSEDED') order by version_no desc limit 1) v on true where e.patient_key=$1 order by e.created_at`, [key])).rows;
      const forms = (await c.query("select id, template_ref, template_version, channel, answers, submitted_at from form_submissions where patient_key=$1 order by submitted_at", [key])).rows;
      const part = (recordType: string, recordId: string, data: unknown) => ({ recordType, recordId, mimeType: "application/json", bytes: Buffer.from(JSON.stringify(data, null, 1)) });
      const parts = [part("PATIENT", key, pat), part("BOOKINGS", key, bookings), ...reports.map((r) => part("REPORT", r.id, r)), part("FORMS", key, forms)];
      const manifest = dataProtection.exportManifest(rowToRequest(row, p.orgId), parts, now);
      await audit(c, p.orgId, p.userId, "DSR_EXPORTED", "data_request", id, { parts: parts.length, manifestSha256: manifest.manifestSha256 });
      return { manifest, parts: parts.map((x) => ({ recordType: x.recordType, recordId: x.recordId, mimeType: x.mimeType, contentBase64: x.bytes.toString("base64") })) };
    });
  }
  /** The patient's records as the engine sees them (record types: PATIENT, BOOKING, REPORT, FORM). */
  async function recordsOf(c: Tx, orgId: string, key: string, market: string): Promise<dataProtection.RecordMeta[]> {
    const m = (recordType: string, rs: Record<string, any>[]) => rs.map((r) => ({ recordId: String(r.id), orgRef: orgId, market, recordType, subjectRef: key, createdOn: asDay(r.created_at), ...(r.last ? { lastActivityOn: asDay(r.last) } : {}) }));
    return [
      ...m("PATIENT", (await c.query("select patient_key id, created_at from patients where patient_key=$1", [key])).rows),
      ...m("BOOKING", (await c.query("select id, created_at from bookings where patient_key=$1", [key])).rows),
      ...m("REPORT", (await c.query("select r.id, r.created_at from reports r join exams e on e.id=r.exam_id where e.patient_key=$1", [key])).rows),
      ...m("FORM", (await c.query("select id, submitted_at created_at from form_submissions where patient_key=$1", [key])).rows),
    ];
  }
  async function retentionInputs(c: Tx, orgId: string) {
    const rules = await getConfig<dataProtection.RetentionRule[]>(c, orgId, "retention_rules", []);
    const holds = (await c.query("select * from legal_holds where org_id=$1", [orgId])).rows.map((h) => ({ holdId: h.id, orgRef: orgId, ...(h.patient_key ? { subjectRef: h.patient_key } : {}), ...(h.record_type ? { recordType: h.record_type } : {}), reason: h.reason, placedBy: h.placed_by, placedAt: new Date(h.placed_at).toISOString(), ...(h.released_at ? { releasedAt: new Date(h.released_at).toISOString() } : {}) }));
    const market = (await c.query("select country from organizations where id=$1", [orgId])).rows[0]?.country ?? "EG";
    return { rules, holds, market };
  }
  /** Erasure: the engine's plan, recorded on the request (what may be erased and what must be kept, with reasons). Nothing is deleted automatically. */
  async function erasurePlanFor(p: Principal, id: string) {
    requirePermission(p, "radiology.admin"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const row = (await c.query("select * from data_requests where org_id=$1 and id=$2", [p.orgId, id])).rows[0]; if (!row) throw new DomainError("NOT_FOUND", "data request");
      if (row.kind !== "ERASURE") throw new DomainError("INVALID_INPUT", "only an erasure request has an erasure plan");
      if (row.state !== "IN_PROGRESS") throw new DomainError("IDENTITY_NOT_VERIFIED", "verify the requester's identity and start the request first");
      const inp = await retentionInputs(c, p.orgId);
      const plan = dataProtection.erasurePlan(await recordsOf(c, p.orgId, row.patient_key, inp.market), inp.rules, inp.holds, rowToRequest(row, p.orgId), now.slice(0, 10));
      await audit(c, p.orgId, p.userId, "DSR_ERASURE_PLANNED", "data_request", id, { erase: plan.erase.length, keep: plan.keep.length });
      return { ...plan, automaticDeletion: false };
    });
  }
  async function placeLegalHold(p: Principal, i: { patientKey?: unknown; recordType?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.admin");
    if (typeof i.reason !== "string" || i.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a reason is required");
    if (i.patientKey === undefined && i.recordType === undefined) throw new DomainError("INVALID_INPUT", "a hold names a patient, a record type or both");
    return db.tenant(p.orgId, async (c) => {
      const id = `lh_${randomUUID().slice(0, 12)}`;
      await c.query("insert into legal_holds(org_id,id,patient_key,record_type,reason,placed_by,placed_at) values($1,$2,$3,$4,$5,$6,$7)", [p.orgId, id, typeof i.patientKey === "string" ? i.patientKey : null, typeof i.recordType === "string" ? i.recordType : null, (i.reason as string).trim(), p.userId, d.now()]);
      await audit(c, p.orgId, p.userId, "LEGAL_HOLD_PLACED", "legal_hold", id, {});
      return { holdId: id };
    });
  }
  async function releaseLegalHold(p: Principal, holdId: string) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      const r = await c.query("update legal_holds set released_at=$3, released_by=$4 where org_id=$1 and id=$2 and released_at is null returning id", [p.orgId, holdId, d.now(), p.userId]);
      if (!r.rowCount) throw new DomainError("NOT_FOUND", "open legal hold");
      await audit(c, p.orgId, p.userId, "LEGAL_HOLD_RELEASED", "legal_hold", holdId, {}); return { holdId, released: true };
    });
  }
  /** Retention review: which records are past their counsel-approved period (none without approved periods) and what is kept and why. A report, never a deletion. */
  async function retentionReview(p: Principal) {
    requirePermission(p, "radiology.admin"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const inp = await retentionInputs(c, p.orgId);
      const keys = (await c.query("select patient_key from patients limit 5000")).rows.map((r) => r.patient_key as string);
      const records: dataProtection.RecordMeta[] = []; for (const k of keys) records.push(...(await recordsOf(c, p.orgId, k, inp.market)));
      return { ...dataProtection.disposalRun(records, inp.rules, inp.holds, p.orgId, now.slice(0, 10)), approvedRules: inp.rules.length, automaticDeletion: false };
    });
  }
  return { receiveDataRequest, moveDataRequest, listDataRequests, dataRequestExport, erasurePlanFor, placeLegalHold, releaseLegalHold, retentionReview };
}
