import { amendExam, chartTooth, compareExams, comparePerio, recordPerioTooth, signExam, signPerio, startExam, startPerioChart, summarisePerio } from "@kiorly/dental-domain";
import type { DentalExam, PerioSnapshot } from "@kiorly/dental-domain";
import { DomainError } from "@kiorly/vertical-framework";
import type { ChartSnapshot } from "@kiorly/vertical-framework";
import { emit } from "./outbox.ts";
import { arr, bad, checkRev, ident, obj, oneOf, patientDob, row, str } from "./core.ts";
import type { Ctx, Op, Rec } from "./core.ts";
import type { Tx } from "./db.ts";

type Snap = ChartSnapshot<any>;
type ChartTable = "exams" | "perio_charts";
const toSnap = (r: Rec): Snap => ({ chartId: r.chart_id, kind: r.meta.kind, subjectRef: r.patient_ref, version: r.version, supersedesVersion: r.meta.supersedesVersion, amendReason: r.meta.amendReason, status: r.status, recordedBy: r.meta.recordedBy, takenAt: r.meta.takenAt, findings: r.findings, signedBy: r.meta.signedBy, signedAt: r.meta.signedAt, sealSha256: r.seal });
const metaOf = (s: Snap) => ({ kind: s.kind, supersedesVersion: s.supersedesVersion, amendReason: s.amendReason, recordedBy: s.recordedBy, takenAt: s.takenAt, signedBy: s.signedBy, signedAt: s.signedAt });
const toExam = (r: Rec): DentalExam => ({ snapshot: toSnap(r), dentition: r.dentition });

async function insertSnap(x: Ctx, t: ChartTable, id: string, s: Snap, dentition = "PERMANENT"): Promise<void> {
  const base = [x.orgId, id, s.chartId, s.version, s.subjectRef, s.status, JSON.stringify(s.findings), s.sealSha256, JSON.stringify(metaOf(s))];
  if (t === "exams") await x.c.query("insert into exams(org_id,id,chart_id,version,patient_ref,status,findings,seal,meta,dentition) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [...base, dentition]);
  else await x.c.query("insert into perio_charts(org_id,id,chart_id,version,patient_ref,status,findings,seal,meta) values($1,$2,$3,$4,$5,$6,$7,$8,$9)", base);
}
async function saveSnap(c: Tx, t: ChartTable, orgId: string, id: string, s: Snap): Promise<void> {
  await c.query(`update ${t} set status=$3, findings=$4, seal=$5, meta=$6, rv=rv+1 where org_id=$1 and id=$2`, [orgId, id, s.status, JSON.stringify(s.findings), s.sealSha256, JSON.stringify(metaOf(s))]);
}
/** Latest version of the patient's chart (any status), or undefined for a first examination. */
async function latest(c: Tx, t: ChartTable, orgId: string, patientRef: string): Promise<Rec | undefined> {
  return (await c.query(`select * from ${t} where org_id=$1 and patient_ref=$2 order by version desc limit 1`, [orgId, patientRef])).rows[0];
}
/** Signing is a credentialed act: the token must carry a VERIFIED credential (manifest safety.requiresCredentialedSignoff). */
export function requireCredential(x: Ctx): void { if (x.p.credentialStatus !== "VERIFIED") throw new DomainError("CREDENTIAL_REQUIRED", "signing needs a verified clinical credential"); }
const fdiOf = (v: unknown) => { const n = Number(v); if (!Number.isInteger(n)) throw bad("tooth must be an FDI number"); return n; };
const view = (r: Rec) => ({ id: r.id, chartId: r.chart_id, version: r.version, patientRef: r.patient_ref, status: r.status, ...(r.dentition ? { dentition: r.dentition } : {}), findings: r.findings, sealSha256: r.seal, signedBy: r.meta.signedBy, signedAt: r.meta.signedAt, supersedesVersion: r.meta.supersedesVersion, amendReason: r.meta.amendReason, rev: r.rv });

export function chartsApi(op: Op) {
  const reload = async (x: Ctx, t: ChartTable, id: string) => view(await row(x.c, t, x.orgId, id));

  const startExamOp = op({ name: "start-exam", perm: ["dental.chart"], write: true, entity: "exam" }, async (x, i: Rec) => {
    const id = ident(i.examId, "examId"); const patientRef = ident(i.patientRef, "patientRef");
    await patientDob(x.c, x.orgId, patientRef);
    const prev = await latest(x.c, "exams", x.orgId, patientRef);
    const e = startExam({ examId: id, patientRef, dentition: oneOf(i.dentition, "dentition", ["PERMANENT", "PRIMARY", "MIXED"]), dentistId: x.p.userId, at: x.now, ...(prev ? { previous: toExam(prev) } : {}) });
    await insertSnap(x, "exams", id, e.snapshot, e.dentition);
    return reload(x, "exams", id);
  });
  const chart = op({ name: "chart-tooth", perm: ["dental.chart"], write: true, entity: "exam" }, async (x, i: Rec) => {
    const id = ident(i.examId, "examId"); const r = await row(x.c, "exams", x.orgId, id, true); checkRev(r, i.expectedRev);
    await saveSnap(x.c, "exams", x.orgId, id, chartTooth(toExam(r), fdiOf(i.tooth), arr(i.findings, "findings")).snapshot);
    return reload(x, "exams", id);
  });
  const sign = op({ name: "sign-exam", perm: ["dental.sign"], write: true, entity: "exam" }, async (x, i: Rec) => {
    requireCredential(x);
    const id = ident(i.examId, "examId"); const r = await row(x.c, "exams", x.orgId, id, true); checkRev(r, i.expectedRev);
    const s = signExam(toExam(r), x.p.userId, x.now).snapshot;
    await saveSnap(x.c, "exams", x.orgId, id, s);
    await emit(x.c, x.orgId, "DentalExamSigned", { examId: id, chartId: s.chartId, patientRef: s.subjectRef, version: s.version, sealSha256: s.sealSha256, signedAt: s.signedAt }, `DentalExamSigned:${id}`, x.now);
    return reload(x, "exams", id);
  });
  const amend = op({ name: "amend-exam", perm: ["dental.sign"], write: true, entity: "exam" }, async (x, i: Rec) => {
    requireCredential(x);
    const r = await row(x.c, "exams", x.orgId, ident(i.examId, "examId"), true);
    const a = amendExam(toExam(r), str(i.reason, "reason", 300), x.p.userId, x.now);
    const id = i.newExamId ? ident(i.newExamId, "newExamId") : `${a.snapshot.chartId}~v${a.snapshot.version}`;
    await insertSnap(x, "exams", id, a.snapshot, a.dentition);
    return reload(x, "exams", id);
  });
  const getExam = op({ name: "get-exam", perm: ["dental.view"] }, async (x, i: { examId: string }) => reload(x, "exams", i.examId));
  const listExams = op({ name: "list-exams", perm: ["dental.view"] }, async (x, i: { patientRef: string }) => ({ exams: (await x.c.query("select * from exams where org_id=$1 and patient_ref=$2 order by version", [x.orgId, i.patientRef])).rows.map((r) => view(r as Rec)) }));
  const compareExamsOp = op({ name: "compare-exams", perm: ["dental.view"] }, async (x, i: Rec) => {
    const [a, b] = (await Promise.all([row(x.c, "exams", x.orgId, i.examId), row(x.c, "exams", x.orgId, i.otherId)])).sort((m, n) => m.version - n.version);
    if (a!.chart_id !== b!.chart_id) throw new DomainError("CHART_MISMATCH", "the two examinations belong to different charts");
    return compareExams(toExam(a!), toExam(b!));
  });

  // Periodontal chart: same snapshot machinery, six sites per tooth. Thresholds come from configuration, never from the request.
  const startPerio = op({ name: "start-perio", perm: ["dental.chart"], write: true, entity: "perio" }, async (x, i: Rec) => {
    const id = ident(i.perioId, "perioId"); const patientRef = ident(i.patientRef, "patientRef");
    await patientDob(x.c, x.orgId, patientRef);
    const prev = await latest(x.c, "perio_charts", x.orgId, patientRef);
    const s = startPerioChart({ chartId: id, patientRef, by: x.p.userId, at: x.now, ...(prev ? { previous: toSnap(prev) as PerioSnapshot } : {}) });
    await insertSnap(x, "perio_charts", id, s);
    return reload(x, "perio_charts", id);
  });
  const recordPerio = op({ name: "record-perio", perm: ["dental.chart"], write: true, entity: "perio" }, async (x, i: Rec) => {
    const id = ident(i.perioId, "perioId"); const r = await row(x.c, "perio_charts", x.orgId, id, true); checkRev(r, i.expectedRev);
    await saveSnap(x.c, "perio_charts", x.orgId, id, recordPerioTooth(toSnap(r) as PerioSnapshot, fdiOf(i.tooth), obj(i.measures, "measures") as never));
    return reload(x, "perio_charts", id);
  });
  const signPerioOp = op({ name: "sign-perio", perm: ["dental.sign"], write: true, entity: "perio" }, async (x, i: Rec) => {
    requireCredential(x);
    const id = ident(i.perioId, "perioId"); const r = await row(x.c, "perio_charts", x.orgId, id, true); checkRev(r, i.expectedRev);
    await saveSnap(x.c, "perio_charts", x.orgId, id, signPerio(toSnap(r) as PerioSnapshot, x.p.userId, x.now));
    return reload(x, "perio_charts", id);
  });
  const getPerio = op({ name: "get-perio", perm: ["dental.view"] }, async (x, i: { perioId: string }) => reload(x, "perio_charts", i.perioId));
  const perioSummary = op({ name: "perio-summary", perm: ["dental.view"] }, async (x, i: { perioId: string }) => summarisePerio(toSnap(await row(x.c, "perio_charts", x.orgId, i.perioId)) as PerioSnapshot, (await x.cfg()).perio));
  const perioCompare = op({ name: "perio-compare", perm: ["dental.view"] }, async (x, i: Rec) => {
    const [a, b] = (await Promise.all([row(x.c, "perio_charts", x.orgId, i.perioId), row(x.c, "perio_charts", x.orgId, i.otherId)])).sort((m, n) => m.version - n.version);
    if (a!.chart_id !== b!.chart_id) throw new DomainError("CHART_MISMATCH", "the two periodontal charts belong to different charts");
    return comparePerio(toSnap(a!) as PerioSnapshot, toSnap(b!) as PerioSnapshot, (await x.cfg()).perio);
  });
  return { startExam: startExamOp, chart, sign, amend, getExam, listExams, compareExams: compareExamsOp, startPerio, recordPerio, signPerio: signPerioOp, getPerio, perioSummary, perioCompare };
}
