import { randomUUID } from "node:crypto";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Deps } from "./deps.ts";
import { featureOn, requireFeature } from "./pacs-integration.ts";

/**
 * R03 radiation dose tracking: the dose a modality reports for an exam (from its RDSR through the edge gateway, from MPPS, or typed from the console) is
 * stored with the exam and the patient, checked against the centre's own reference levels (set by its medical physicist: none ship, so without them
 * nothing is flagged), and an exceeded level opens an alert for the physicist to review with a note. The patient's cumulative record shows counts and
 * summed CTDIvol/DLP/DAP/fluoroscopy time as reported; no effective dose is estimated (that needs conversion coefficients approved by the physicist).
 * Values are recorded, never altered; a second report from the same source for the same exam is refused. radiology.dose_tracking ON by default.
 */
export const FLAG_DOSE = "radiology.dose_tracking";
const METRICS = { CTDIVOL: "ctdivol_mgy", DLP: "dlp_mgycm", DAP: "dap_gycm2", FLUORO_SECONDS: "fluoro_seconds" } as const;
type Metric = keyof typeof METRICS;
const INPUT: Record<Metric, "ctdiVolMgy" | "dlpMgyCm" | "dapGyCm2" | "fluoroSeconds"> = { CTDIVOL: "ctdiVolMgy", DLP: "dlpMgyCm", DAP: "dapGyCm2", FLUORO_SECONDS: "fluoroSeconds" };
export interface ReferenceLevel { modality: string; serviceCode?: string; metric: Metric; level: number; setBy: string; basis: string }
export function checkReferenceLevels(v: unknown): void {
  const bad = (m: string) => { throw new DomainError("INVALID_CONFIG", `dose reference levels: ${m}`); };
  if (!Array.isArray(v) || v.length > 500) bad("a list of levels");
  const seen = new Set<string>();
  for (const l of v as ReferenceLevel[]) {
    if (!l || typeof l.modality !== "string" || !(l.metric in METRICS) || typeof l.level !== "number" || !Number.isFinite(l.level) || l.level <= 0) bad("each level has a modality, a metric (CTDIVOL, DLP, DAP, FLUORO_SECONDS) and a positive level");
    if (typeof l.setBy !== "string" || !l.setBy.trim() || typeof l.basis !== "string" || !l.basis.trim()) bad("each level names the physicist who set it (setBy) and its basis (e.g. national DRL, local survey)");
    if (l.serviceCode !== undefined && typeof l.serviceCode !== "string") bad("serviceCode is text");
    const k = `${l.modality}|${l.serviceCode ?? "*"}|${l.metric}`; if (seen.has(k)) bad(`${k} is listed twice`); seen.add(k);
  }
}
const num = (v: unknown, name: string) => { if (v === undefined || v === null) return null; if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1e7) throw new DomainError("INVALID_INPUT", `${name} must be a non-negative number`); return v; };
const DOSE_STATES = ["IN_PROGRESS", "ACQUIRED", "INCOMPLETE", "TRANSFER_FAILED", "STUDY_HOLD", "IMAGES_RECEIVED", "QC_PASSED", "QC_FAILED", "REPEAT_REQUIRED"];

export function doseApi(d: Deps) {
  const { db } = d;
  /** From the radiographer (CONSOLE) or the edge gateway (RDSR, MPPS: radiology.gateway). */
  async function recordDose(p: Principal, examId: string, i: { source?: unknown; ctdiVolMgy?: unknown; dlpMgyCm?: unknown; dapGyCm2?: unknown; fluoroSeconds?: unknown }) {
    if (!(p.permissions ?? []).includes("radiology.gateway")) requirePermission(p, "radiology.acquire");
    if (!["RDSR", "MPPS", "CONSOLE"].includes(i.source as string)) throw new DomainError("INVALID_INPUT", "source must be RDSR, MPPS or CONSOLE");
    const vals = Object.fromEntries((Object.keys(METRICS) as Metric[]).map((m) => [m, num(i[INPUT[m]], INPUT[m])])) as Record<Metric, number | null>;
    if (Object.values(vals).every((v) => v === null)) throw new DomainError("INVALID_INPUT", "at least one dose value is required");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_DOSE);
      const ex = (await c.query("select e.id, e.patient_key, e.modality, e.state, s.code service_code from exams e join bookings b on b.id=e.booking_id join services s on s.id=b.service_id where e.id=$1", [examId])).rows[0];
      if (!ex) throw new DomainError("NOT_FOUND", "exam");
      if (!DOSE_STATES.includes(ex.state)) throw new DomainError("INVALID_TRANSITION", `no dose before the exam has started (${ex.state})`);
      const id = randomUUID();
      const ins = await c.query("insert into dose_records(org_id,id,exam_id,patient_key,modality,service_code,source,ctdivol_mgy,dlp_mgycm,dap_gycm2,fluoro_seconds,recorded_by,recorded_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict (org_id,exam_id,source) do nothing",
        [p.orgId, id, examId, ex.patient_key, ex.modality, ex.service_code, i.source, vals.CTDIVOL, vals.DLP, vals.DAP, vals.FLUORO_SECONDS, p.userId, now]);
      if (!ins.rowCount) throw new DomainError("DUPLICATE", `a ${i.source} dose report for this exam is already recorded`);
      const levels = ((await c.query("select value from config_versions where org_id=$1 and key='dose_reference_levels' order by version desc limit 1", [p.orgId])).rows[0]?.value ?? []) as ReferenceLevel[];
      const alerts: { metric: Metric; value: number; level: number }[] = [];
      for (const m of Object.keys(METRICS) as Metric[]) {
        const v = vals[m]; if (v === null) continue;
        // the most specific level wins: this service's, else the modality's
        const l = levels.find((x) => x.metric === m && x.modality === ex.modality && x.serviceCode === ex.service_code) ?? levels.find((x) => x.metric === m && x.modality === ex.modality && !x.serviceCode);
        if (!l || v <= l.level) continue;
        await c.query("insert into dose_alerts(org_id,id,exam_id,dose_record_id,metric,value,level,level_set_by,state,created_at) values($1,$2,$3,$4,$5,$6,$7,$8,'OPEN',$9)", [p.orgId, randomUUID(), examId, id, m, v, l.level, l.setBy, now]);
        alerts.push({ metric: m, value: v, level: l.level });
      }
      await audit(c, p.orgId, p.userId, "DOSE_RECORDED", "exam", examId, { source: i.source, alerts: alerts.length });
      return { doseRecordId: id, alerts };
    });
  }
  /** The edge gateway's RDSR (R03): the exam is found by its accession; values exactly as the modality reported them. Gateway identity only. */
  async function recordGatewayDose(p: Principal, i: { accessionNumber?: unknown; ctdiVolMgy?: unknown; dlpMgyCm?: unknown; dapGyCm2?: unknown; fluoroSeconds?: unknown }) {
    requirePermission(p, "radiology.gateway");
    if (typeof i.accessionNumber !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(i.accessionNumber)) throw new DomainError("INVALID_INPUT", "accessionNumber is required");
    const examId = await db.tenant(p.orgId, async (c) => (await c.query("select id from exams where accession=$1", [i.accessionNumber])).rows[0]?.id as string | undefined);
    if (!examId) throw new DomainError("NOT_FOUND", "exam");
    return recordDose(p, examId, { source: "RDSR", ctdiVolMgy: i.ctdiVolMgy, dlpMgyCm: i.dlpMgyCm, dapGyCm2: i.dapGyCm2, fluoroSeconds: i.fluoroSeconds });
  }
  async function doseAlerts(p: Principal, q: { state?: string } = {}) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => ({ alerts: (await c.query("select a.*, e.accession, e.modality from dose_alerts a join exams e on e.id=a.exam_id where a.org_id=$1 and ($2::text is null or a.state=$2) order by a.created_at desc limit 500", [p.orgId, q.state ?? null])).rows
      .map((r) => ({ id: r.id, examId: r.exam_id, accession: r.accession, modality: r.modality, metric: r.metric, value: Number(r.value), level: Number(r.level), levelSetBy: r.level_set_by, state: r.state, reviewedBy: r.reviewed_by, reviewNote: r.review_note, createdAt: new Date(r.created_at).toISOString() })) }));
  }
  /** The physicist (radiology.equipment.manage) reviews an alert with what was found (justified, protocol to optimise, equipment to check). */
  async function reviewDoseAlert(p: Principal, id: string, i: { note?: unknown }) {
    requirePermission(p, "radiology.equipment.manage");
    if (typeof i.note !== "string" || i.note.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a review note is required");
    return db.tenant(p.orgId, async (c) => {
      const u = await c.query("update dose_alerts set state='REVIEWED', reviewed_by=$3, review_note=$4, reviewed_at=$5 where org_id=$1 and id=$2 and state='OPEN' returning id", [p.orgId, id, p.userId, (i.note as string).trim(), d.now()]);
      if (!u.rowCount) throw new DomainError("NOT_FOUND", "open dose alert");
      await audit(c, p.orgId, p.userId, "DOSE_ALERT_REVIEWED", "dose_alert", id); return { id, state: "REVIEWED" };
    });
  }
  /** Cumulative record over the last `months` (default 12): per modality, examinations and summed reported values. */
  async function patientDose(p: Principal, patientKey: string, months = 12) {
    requirePermission(p, "radiology.view");
    if (!Number.isInteger(months) || months < 1 || months > 120) throw new DomainError("INVALID_INPUT", "months is 1 to 120");
    return db.tenant(p.orgId, async (c) => {
      if (!(await featureOn(c, p.orgId, FLAG_DOSE))) throw new DomainError("FEATURE_DISABLED", `${FLAG_DOSE} is off for this organisation`);
      if (!(await c.query("select 1 from patients where patient_key=$1", [patientKey])).rowCount) throw new DomainError("NOT_FOUND", "patient");
      const since = new Date(Date.parse(d.now()) - months * 30.44 * 86_400_000).toISOString();
      const rows = (await c.query("select modality, count(distinct exam_id)::int exams, sum(ctdivol_mgy)::float ctdivol, sum(dlp_mgycm)::float dlp, sum(dap_gycm2)::float dap, sum(fluoro_seconds)::float fluoro from dose_records where org_id=$1 and patient_key=$2 and recorded_at >= $3 group by modality order by modality", [p.orgId, patientKey, since])).rows;
      await audit(c, p.orgId, p.userId, "PATIENT_DOSE_READ", "patient", patientKey);
      return { months, byModality: rows.map((r) => ({ modality: r.modality, exams: r.exams, sumCtdiVolMgy: r.ctdivol, sumDlpMgyCm: r.dlp, sumDapGyCm2: r.dap, sumFluoroSeconds: r.fluoro })), effectiveDose: null, note: "reported values summed; no effective dose estimate" };
    });
  }
  return { recordDose, recordGatewayDose, doseAlerts, reviewDoseAlert, patientDose };
}
