import { flagOn } from "./pacs-integration.ts";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { DomainError, MODALITIES, REPORT_LANGUAGES, applyEvent, reportMachine, verifySeal } from "@kiorly/radiology-domain";
import type { ReportLanguage, ReportVersion } from "@kiorly/radiology-domain";
import { buildWorklistItem, mppsToExamEvent } from "@kiorly/radiology-adapters";
import type { MppsMessage } from "@kiorly/radiology-adapters";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import { emit } from "./outbox.ts";
import { requirePermission, requireRole } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { setupApi } from "./setup.ts";
import { sealedHtml, sealedPdf, sealedPdfShaped } from "./sealed-document.ts";
import type { SealedDoc } from "./sealed-document.ts";
import type { Deps } from "./deps.ts";
import { postLedger, postMirror } from "@kiorly/vertical-framework";

type Row = Record<string, any>;
const nf = (x: unknown, what: string) => { if (!x) throw new DomainError("NOT_FOUND", what); return x as Row; };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
const newCode = () => { const b = randomBytes(12); return [0, 4, 8].map((i) => Array.from(b.subarray(i, i + 4), (x) => ALPHABET[x % ALPHABET.length]).join("")).join("-"); };

/** RIS billing hook: one charge per completed examination, priced from the service catalogue. Idempotent. Billing never gates a clinical step. */
export async function captureCharge(c: Tx, orgId: string, examId: string, now: string): Promise<string | null> {
  const ex = (await c.query("select e.id, e.booking_id, e.accession, b.service_id from exams e join bookings b on b.id=e.booking_id where e.id=$1", [examId])).rows[0];
  if (!ex) return null;
  const svc = (await c.query("select code, name_en, price_minor from services where id=$1", [ex.service_id])).rows[0]; if (!svc) return null;
  const id = randomUUID();
  const r = await c.query("insert into charge_items(id,org_id,exam_id,booking_id,service_id,code,description,amount_minor,created_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (exam_id) do nothing", [id, orgId, examId, ex.booking_id, ex.service_id, svc.code, svc.name_en, svc.price_minor, now]);
  if (!r.rowCount) return null;
  await audit(c, orgId, "system", "CHARGE_CAPTURED", "charge", id, { examId, code: svc.code });
  if (Number(svc.price_minor) > 0) await postLedger(c, orgId, { postingKey: `charge:${id}`, kind: "CHARGE", debit: "RECEIVABLE", credit: "REVENUE", amountMinor: Number(svc.price_minor), currency: "EGP", sourceType: "charge", sourceId: id }); // E31 Gate D
  await emit(c, orgId, "RadiologyChargeCaptured", { examId, serviceCode: svc.code, amountMinor: Number(svc.price_minor) }, `RadiologyChargeCaptured:${examId}`, now);
  return id;
}

const PRESET = {
  XRAY: { en: "X-ray", ar: "أشعة سينية", price: 30000, minutes: 15 }, US: { en: "Ultrasound", ar: "موجات صوتية", price: 40000, minutes: 30 },
  CT: { en: "CT scan", ar: "أشعة مقطعية", price: 120000, minutes: 30 }, MRI: { en: "MRI", ar: "رنين مغناطيسي", price: 250000, minutes: 45 },
  MAMMO: { en: "Mammography", ar: "أشعة الثدي", price: 90000, minutes: 30 }, DEXA: { en: "Bone density (DEXA)", ar: "قياس كثافة العظام", price: 70000, minutes: 20 },
} as const;
const BUILTIN_TEMPLATES: { modality: string; en: [string, string, string, string]; ar: [string, string, string, string] }[] = [
  { modality: "XRAY", en: ["Chest X-ray, normal", "PA view.", "Lungs are clear. Heart size and mediastinum are normal. No pleural effusion or pneumothorax. Bony thorax is intact.", "No acute cardiopulmonary abnormality."], ar: ["أشعة صدر طبيعية", "وضع أمامي خلفي.", "الرئتان صافيتان. حجم القلب والمنصف طبيعيان. لا انصباب جنبي ولا استرواح صدر. القفص الصدري سليم.", "لا توجد علامات حادة بالقلب أو الرئتين."] },
  { modality: "US", en: ["Abdominal ultrasound, normal", "Real-time grayscale and colour Doppler of the upper abdomen.", "Liver, gallbladder, spleen, pancreas and both kidneys are normal in size and echotexture. No free fluid.", "Normal abdominal ultrasound."], ar: ["موجات صوتية على البطن طبيعية", "فحص بالتدرج الرمادي والدوبلر الملون للبطن العلوي.", "الكبد والمرارة والطحال والبنكرياس والكليتان طبيعية الحجم والكثافة. لا يوجد سائل حر.", "فحص طبيعي للبطن."] },
  { modality: "CT", en: ["CT head, normal", "Axial non-contrast CT of the head.", "No intracranial haemorrhage, mass effect or midline shift. Ventricles and sulci are normal for age.", "No acute intracranial abnormality."], ar: ["أشعة مقطعية على المخ طبيعية", "مقاطع محورية بدون صبغة.", "لا نزيف ولا ضغط كتلي ولا إزاحة. البطينات والأخاديد طبيعية للعمر.", "لا توجد علامات حادة داخل الجمجمة."] },
  { modality: "MRI", en: ["MRI brain, normal", "Multiplanar multisequence MRI of the brain.", "No restricted diffusion, mass or haemorrhage. Normal grey-white differentiation.", "Normal MRI of the brain."], ar: ["رنين على المخ طبيعي", "رنين متعدد المقاطع والتتابعات.", "لا يوجد تقييد انتشار ولا كتلة ولا نزيف. تمايز طبيعي بين المادتين الرمادية والبيضاء.", "رنين طبيعي على المخ."] },
  { modality: "MAMMO", en: ["Mammogram, BI-RADS 1", "Bilateral CC and MLO views.", "Breasts are symmetric with scattered fibroglandular tissue. No mass, suspicious calcification or architectural distortion.", "BI-RADS 1: negative. Routine screening is advised."], ar: ["أشعة ثدي BI-RADS 1", "وضعان علوي وجانبي للثديين.", "الثديان متماثلان بنسيج غدي ليفي متناثر. لا كتلة ولا تكلسات مشبوهة ولا تشوه بنيوي.", "BI-RADS 1: سلبي. يُنصح بالفحص الدوري."] },
];

export function risApi(d: Deps, hooks: { completeAcquisition: (p: Principal, examId: string, outcome: "COMPLETE" | "INCOMPLETE") => Promise<{ state: string }> }) {
  const { db } = d;
  const setup = setupApi(d);
  const base = (d.publicBaseUrl ?? "").replace(/\/$/, "");

  const loadReport = async (c: Tx, reportId: string, lock = false) => {
    const r = nf((await c.query("select r.*, e.department_id, e.patient_key, e.accession, e.modality, e.booking_id, e.referral_id from reports r join exams e on e.id=r.exam_id where r.id=$1", [reportId])).rows[0], "report");
    const v = nf((await c.query(`select data from report_versions where report_id=$1 and version_no=$2${lock ? " for update" : ""}`, [reportId, r.current_version])).rows[0], "report version");
    return { report: r, version: v.data as ReportVersion };
  };
  const saveVersion = (c: Tx, orgId: string, v: ReportVersion) => c.query("insert into report_versions(report_id,version_no,org_id,state,data) values($1,$2,$3,$4,$5) on conflict (report_id,version_no) do update set state=excluded.state, data=excluded.data", [v.reportId, v.versionNo, orgId, v.state.state, JSON.stringify(v)]);

  // ================= Templates (per centre, versioned, EN and AR) =================
  type TemplateIn = { modality: string; nameEn: string; nameAr?: string; nameFr?: string; nameEs?: string; language: ReportLanguage; technique?: string; findings?: string; impression?: string };
  const validTemplate = (i: TemplateIn) => {
    if (!(i.modality in MODALITIES)) throw new DomainError("INVALID_TEMPLATE", "unknown modality");
    if (!i.nameEn?.trim() || !(REPORT_LANGUAGES as readonly string[]).includes(i.language)) throw new DomainError("INVALID_TEMPLATE", "name and language are required");
    if ([i.technique, i.findings, i.impression].some((x) => (x ?? "").length > 8000)) throw new DomainError("INVALID_TEMPLATE", "text too long");
  };
  async function createTemplate(p: Principal, i: TemplateIn) {
    requirePermission(p, "radiology.admin"); validTemplate(i);
    const id = randomUUID();
    return db.tenant(p.orgId, async (c) => { await c.query("insert into report_templates(id,org_id,modality,name_en,name_ar,name_fr,name_es,language,technique,findings,impression,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [id, p.orgId, i.modality, i.nameEn, i.nameAr ?? "", i.nameFr ?? "", i.nameEs ?? "", i.language, i.technique ?? "", i.findings ?? "", i.impression ?? "", p.userId]); await audit(c, p.orgId, p.userId, "TEMPLATE_CREATED", "template", id); return { id, version: 1 }; });
  }
  async function updateTemplate(p: Principal, id: string, i: Partial<TemplateIn> & { active?: boolean }) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      const cur = nf((await c.query("select * from report_templates where id=$1 for update", [id])).rows[0], "template");
      const m = { modality: i.modality ?? cur.modality, nameEn: i.nameEn ?? cur.name_en, nameAr: i.nameAr ?? cur.name_ar, nameFr: i.nameFr ?? cur.name_fr ?? "", nameEs: i.nameEs ?? cur.name_es ?? "", language: (i.language ?? cur.language) as ReportLanguage, technique: i.technique ?? cur.technique, findings: i.findings ?? cur.findings, impression: i.impression ?? cur.impression };
      validTemplate(m);
      await c.query("update report_templates set modality=$2,name_en=$3,name_ar=$4,name_fr=$10,name_es=$11,language=$5,technique=$6,findings=$7,impression=$8,active=$9,version=version+1,updated_at=now() where id=$1", [id, m.modality, m.nameEn, m.nameAr, m.language, m.technique, m.findings, m.impression, i.active ?? cur.active, m.nameFr, m.nameEs]);
      await audit(c, p.orgId, p.userId, "TEMPLATE_UPDATED", "template", id, { version: cur.version + 1 }); return { id, version: cur.version + 1 };
    });
  }
  async function listTemplates(p: Principal, modality?: string) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => (await c.query("select id, modality, name_en, name_ar, name_fr, name_es, language, technique, findings, impression, version, active from report_templates where ($1::text is null or modality=$1) and ($2 or active) order by modality, name_en", [modality ?? null, p.permissions.includes("radiology.admin")])).rows);
  }
  /** Copies a template into the open draft. The radiologist still edits and signs; a template never signs or releases anything. */
  async function applyTemplate(p: Principal, reportId: string, templateId: string) {
    requirePermission(p, "radiology.report");
    return db.tenant(p.orgId, async (c) => {
      const { report, version } = await loadReport(c, reportId, true);
      if (report.assignee !== p.userId) throw new DomainError("NOT_ASSIGNED_RADIOLOGIST", "only the assigned radiologist edits this report");
      if (version.state.state !== "DRAFT") throw new DomainError("SIGNED_IMMUTABLE", `report version is ${version.state.state}`);
      const t = nf((await c.query("select * from report_templates where id=$1 and active", [templateId])).rows[0], "template");
      if (t.modality !== report.modality) throw new DomainError("TEMPLATE_MODALITY_MISMATCH", "template is for another modality");
      const next: ReportVersion = { ...version, content: { language: t.language, technique: t.technique, findings: t.findings, impression: t.impression }, draftSaves: version.draftSaves + 1, aiHumanReviewed: false };
      await saveVersion(c, p.orgId, next); await audit(c, p.orgId, p.userId, "TEMPLATE_APPLIED", "report", reportId, { templateId, templateVersion: t.version });
      return { content: next.content };
    });
  }

  /** An administrator hands an unfinished report to another radiologist (someone left, is away or conflicted). Only an open draft moves; a signed version never changes hands. */
  async function reassignReport(p: Principal, reportId: string, radiologistId: string, reason: string) {
    requirePermission(p, "radiology.admin");
    if (!radiologistId?.trim() || !reason?.trim()) throw new DomainError("REASON_REQUIRED", "name the new radiologist and give a reason");
    return db.tenant(p.orgId, async (c) => {
      const { report, version } = await loadReport(c, reportId, true);
      if (!["DRAFT", "IN_REVIEW"].includes(version.state.state)) throw new DomainError("INVALID_TRANSITION", `report is ${version.state.state}`);
      await c.query("update reports set assignee=$2 where id=$1", [reportId, radiologistId]);
      if (version.state.state === "IN_REVIEW") await saveVersion(c, p.orgId, { ...version, state: applyEvent(reportMachine, version.state, "return_to_draft", { key: `${reportId}:v${version.versionNo}:reassign:${d.now()}`, actor: p.userId, at: d.now() }).entity });
      await audit(c, p.orgId, p.userId, "REPORT_REASSIGNED", "report", reportId, { from: report.assignee, to: radiologistId, reason });
      return { assignee: radiologistId };
    });
  }

  // ================= Peer review =================
  async function reviewReport(p: Principal, reportId: string, decision: "APPROVED" | "RETURNED", comment: string) {
    requirePermission(p, "radiology.sign");
    if (p.clinicalRole !== "RADIOLOGIST") throw new DomainError("SIGNER_ROLE", "peer review is done by a radiologist");
    if (decision === "RETURNED" && !comment?.trim()) throw new DomainError("REASON_REQUIRED", "say what to change");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const { report, version } = await loadReport(c, reportId, true);
      requirePermission(p, "radiology.sign", report.department_id);
      if (report.assignee === p.userId) throw new DomainError("SELF_REVIEW_FORBIDDEN", "a report cannot be reviewed by its own author");
      if (version.state.state !== "IN_REVIEW") throw new DomainError("INVALID_TRANSITION", `report is ${version.state.state}, not in review`);
      await c.query("insert into report_peer_reviews(id,org_id,report_id,version_no,reviewer,decision,comment) values($1,$2,$3,$4,$5,$6,$7)", [randomUUID(), p.orgId, reportId, version.versionNo, p.userId, decision, comment ?? ""]);
      let v = version;
      if (decision === "RETURNED") { v = { ...version, state: applyEvent(reportMachine, version.state, "return_to_draft", { key: `${reportId}:v${version.versionNo}:return:${now}`, actor: p.userId, at: now }).entity }; await saveVersion(c, p.orgId, v); }
      await audit(c, p.orgId, p.userId, `PEER_REVIEW_${decision}`, "report", reportId, { versionNo: version.versionNo });
      return { state: v.state.state };
    });
  }
  async function peerReviewQueue(p: Principal) {
    requirePermission(p, "radiology.sign");
    return db.tenant(p.orgId, async (c) => (await c.query("select r.id report_id, e.accession, e.modality, r.assignee, v.version_no from reports r join exams e on e.id=r.exam_id join report_versions v on v.report_id=r.id and v.version_no=r.current_version where v.state='IN_REVIEW' and r.assignee<>$1 order by e.created_at", [p.userId])).rows);
  }
  /** Used by sign: with peer review required, an APPROVED review by someone else must exist for this very version. */
  async function requireApprovedReview(c: Tx, report: Row, version: ReportVersion) {
    const ok = (await c.query("select 1 from report_peer_reviews where report_id=$1 and version_no=$2 and decision='APPROVED' and reviewer<>$3 limit 1", [report.id, version.versionNo, report.assignee])).rowCount;
    if (!ok) throw new DomainError("PEER_REVIEW_REQUIRED", "an approving peer review is required before signing");
  }

  // ================= Sealed documents and public verification =================
  async function ensureVerification(c: Tx, orgId: string, v: ReportVersion): Promise<string> {
    const cur = (await c.query("select code from report_verifications where report_id=$1 and version_no=$2", [v.reportId, v.versionNo])).rows[0];
    if (cur) return cur.code;
    const code = newCode();
    await c.query("insert into report_verifications(code,org_id,report_id,version_no,content_hash,signed_at) values($1,$2,$3,$4,$5,$6)", [code, orgId, v.reportId, v.versionNo, v.seal!.contentHash, v.seal!.signedAt]);
    return code;
  }
  /** Public, unauthenticated, rate limited by the HTTP layer. Answers whether a code belongs to a sealed report and whether it is current. Never any patient or clinical content. */
  async function verifyReportPublic(code: string): Promise<{ valid: boolean; centre?: string; signedAt?: string; versionNo?: number; status?: "CURRENT" | "SUPERSEDED" }> {
    const norm = String(code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (norm.length !== 12) return { valid: false };
    const fmt = `${norm.slice(0, 4)}-${norm.slice(4, 8)}-${norm.slice(8)}`;
    return db.system(async (c) => {
      const r = (await c.query("select rv.*, o.name from report_verifications rv join organizations o on o.id=rv.org_id where rv.code=$1", [fmt])).rows[0];
      if (!r) return { valid: false };
      const v = (await c.query("select data from report_versions where report_id=$1 and version_no=$2", [r.report_id, r.version_no])).rows[0]?.data as ReportVersion | undefined;
      if (!v || !verifySeal(v) || v.seal!.contentHash !== r.content_hash || !["RELEASED", "SUPERSEDED"].includes(v.state.state)) return { valid: false };
      return { valid: true, centre: r.name, signedAt: new Date(r.signed_at).toISOString(), versionNo: r.version_no, status: v.state.state === "RELEASED" ? "CURRENT" : "SUPERSEDED" };
    });
  }
  async function buildDoc(c: Tx, orgId: string, reportId: string, versionNo?: number): Promise<SealedDoc> {
    const r = nf((await c.query("select r.*, e.patient_key, e.accession, e.modality, e.booking_id from reports r join exams e on e.id=r.exam_id where r.id=$1", [reportId])).rows[0], "report");
    // K2: with no version asked for, serve the latest RELEASED one. current_version points at an amendment draft while one is being written, and a draft is not
    // released: before this, patients and referrers lost access to the valid released report for as long as an amendment was open.
    const vn = versionNo ?? ((await c.query("select max(version_no) as v from report_versions where report_id=$1 and state='RELEASED'", [reportId])).rows[0]?.v as number | null) ?? r.current_version;
    const v = nf((await c.query("select data from report_versions where report_id=$1 and version_no=$2", [reportId, vn])).rows[0], "report version").data as ReportVersion;
    if (!["RELEASED", "SUPERSEDED"].includes(v.state.state)) throw new DomainError("REPORT_NOT_RELEASED", "only released reports have a sealed document");
    if (!verifySeal(v)) throw new DomainError("SEAL_BROKEN", "report content does not match its seal");
    const org = (await c.query("select name from organizations where id=$1", [orgId])).rows[0];
    const pt = (await c.query("select full_name, dob from patients where patient_key=$1", [r.patient_key])).rows[0];
    const svc = (await c.query("select s.name_en from bookings b join services s on s.id=b.service_id where b.id=$1", [r.booking_id])).rows[0];
    const code = await ensureVerification(c, orgId, v);
    return { centreName: org?.name ?? "", patientName: pt?.full_name ?? "", patientDob: pt ? new Date(pt.dob).toISOString().slice(0, 10) : "", accession: r.accession, modality: r.modality, procedure: svc?.name_en ?? "",
      language: v.content.language, technique: v.content.technique, findings: v.content.findings, impression: v.content.impression, versionNo: v.versionNo, kind: v.kind, reason: v.reason,
      signedBy: v.seal!.signedBy, signedAt: v.seal!.signedAt, contentHash: v.seal!.contentHash, verificationCode: code, verifyUrl: `${base}/app/verify.html?code=${code}`, state: v.state.state,
      ...(v.content.keyImages?.length ? { keyImages: v.content.keyImages.map((k) => ({ label: k.label, seriesInstanceUid: k.seriesInstanceUid, sopInstanceUid: k.sopInstanceUid, ...(k.frame ? { frame: k.frame } : {}), ...(k.annotations?.length ? { annotations: k.annotations.map((a) => ({ kind: a.kind, ...(a.text ? { text: a.text } : {}) })) } : {}) })) } : {}) };
  }
  async function sealedDocument(p: Principal, reportId: string, format: "html" | "pdf", versionNo?: number) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => {
      const dep = nf((await c.query("select e.department_id from reports r join exams e on e.id=r.exam_id where r.id=$1", [reportId])).rows[0], "report"); requirePermission(p, "radiology.view", dep.department_id);
      const doc = await buildDoc(c, p.orgId, reportId, versionNo);
      await audit(c, p.orgId, p.userId, "SEALED_DOCUMENT_READ", "report", reportId, { format, versionNo: doc.versionNo });
      return format === "pdf" ? { contentType: "application/pdf", body: d.pdfFont ? sealedPdfShaped(doc, d.pdfFont) : sealedPdf(doc) } : { contentType: "text/html; charset=utf-8", body: Buffer.from(sealedHtml(doc)) };
    });
  }

  // ================= Sharing (patient, referrer, third party) with consent, expiry, revocation and an access trail =================
  const BASIS = ["PATIENT_REQUEST", "PATIENT_PORTAL", "REFERRING_CLINICIAN_OF_RECORD", "LEGAL_REQUIREMENT"] as const;
  async function createShareCore(c: Tx, actor: { userId: string; orgId: string }, reportId: string, i: { audience: "PATIENT" | "REFERRER" | "THIRD_PARTY"; basis: (typeof BASIS)[number]; consentBy: string; expiresInHours?: number }) {
    if (!["PATIENT", "REFERRER", "THIRD_PARTY"].includes(i.audience) || !BASIS.includes(i.basis)) throw new DomainError("CONSENT_REQUIRED", "audience and a recognised consent basis are required");
    if (!i.consentBy?.trim()) throw new DomainError("CONSENT_REQUIRED", "record who gave consent");
    if (i.audience === "THIRD_PARTY" && !["PATIENT_REQUEST", "PATIENT_PORTAL", "LEGAL_REQUIREMENT"].includes(i.basis)) throw new DomainError("CONSENT_REQUIRED", "a third party needs the patient's request or a legal requirement");
    const hours = i.expiresInHours ?? 72; if (!(hours >= 1 && hours <= 168)) throw new DomainError("INVALID_EXPIRY", "expiry is 1 to 168 hours");
    const { report, version } = await loadReport(c, reportId);
    if (version.state.state !== "RELEASED") throw new DomainError("REPORT_NOT_RELEASED", "only a released report is shared");
    if (i.audience === "REFERRER" && i.basis === "REFERRING_CLINICIAN_OF_RECORD" && !report.referral_id) throw new DomainError("CONSENT_REQUIRED", "this examination has no referring clinician of record");
    const token = randomBytes(32).toString("base64url"); const id = randomUUID();
    const expires = new Date(Date.parse(d.now()) + hours * 3600_000).toISOString();
    await c.query("insert into report_shares(id,org_id,report_id,version_no,audience,token_hash,consent_basis,consent_by,expires_at,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [id, actor.orgId, reportId, version.versionNo, i.audience, sha(token), i.basis, i.consentBy, expires, actor.userId]);
    await audit(c, actor.orgId, actor.userId, "REPORT_SHARED", "report", reportId, { shareId: id, audience: i.audience, basis: i.basis, expires });
    await emit(c, actor.orgId, "RadiologyReportShared", { reportId, versionNo: version.versionNo, audience: i.audience }, `RadiologyReportShared:${id}`, d.now());
    return { shareId: id, token, url: `${base}/app/shared.html#${token}`, expiresAt: expires };
  }
  async function createShare(p: Principal, reportId: string, i: { audience: "PATIENT" | "REFERRER" | "THIRD_PARTY"; basis: (typeof BASIS)[number]; consentBy: string; expiresInHours?: number }) {
    requirePermission(p, "radiology.release");
    return db.tenant(p.orgId, async (c) => { const { report } = await loadReport(c, reportId); requirePermission(p, "radiology.release", report.department_id); return createShareCore(c, p, reportId, i); });
  }
  /** The patient shares their own released report (portal consent is implied by the act and recorded). */
  async function patientShare(p: Principal, reportId: string, i: { audience: "REFERRER" | "THIRD_PARTY"; expiresInHours?: number }) {
    requireRole(p, "PATIENT");
    return db.tenant(p.orgId, async (c) => { const { report } = await loadReport(c, reportId); if (report.patient_key !== p.patientKey) throw new DomainError("NOT_FOUND", "report"); return createShareCore(c, p, reportId, { audience: i.audience, basis: "PATIENT_PORTAL", consentBy: p.userId, expiresInHours: i.expiresInHours }); });
  }
  async function listShares(p: Principal, reportId: string) {
    requirePermission(p, "radiology.release");
    return db.tenant(p.orgId, async (c) => (await c.query("select id, audience, consent_basis, consent_by, expires_at, revoked_at, created_by, created_at, access_count, last_access_at from report_shares where report_id=$1 order by created_at desc", [reportId])).rows);
  }
  async function revokeShare(p: Principal, shareId: string) {
    if (p.role !== "PATIENT") requirePermission(p, "radiology.release");
    return db.tenant(p.orgId, async (c) => {
      const s = nf((await c.query("select s.*, e.patient_key from report_shares s join reports r on r.id=s.report_id join exams e on e.id=r.exam_id where s.id=$1 for update", [shareId])).rows[0], "share");
      if (p.role === "PATIENT" && s.patient_key !== p.patientKey) throw new DomainError("NOT_FOUND", "share");
      if (!s.revoked_at) { await c.query("update report_shares set revoked_at=now() where id=$1", [shareId]); await audit(c, p.orgId, p.userId, "SHARE_REVOKED", "report", s.report_id, { shareId }); }
      return { revoked: true };
    });
  }
  /** Public: the link holder gets the sealed document and nothing else. Uniform NOT_FOUND for unknown, expired and revoked links. */
  async function openShare(token: string, format: "html" | "json" = "html") {
    const row = await db.system(async (c) => (await c.query("select * from report_shares where token_hash=$1", [sha(String(token ?? ""))])).rows[0]);
    if (!row || row.revoked_at || Date.parse(row.expires_at) <= Date.parse(d.now())) throw new DomainError("NOT_FOUND", "link");
    return db.tenant(row.org_id, async (c) => {
      // K2: a link made for a version that an amendment has since replaced serves the latest released version (the recipient must never be left on superseded content).
      const pinned = (await c.query("select data->'state'->>'state' as st from report_versions where report_id=$1 and version_no=$2", [row.report_id, row.version_no])).rows[0]?.st as string | undefined;
      const doc = await buildDoc(c, row.org_id, row.report_id, pinned === "SUPERSEDED" ? undefined : row.version_no);
      await c.query("update report_shares set access_count=access_count+1, last_access_at=now() where id=$1", [row.id]);
      await audit(c, row.org_id, `share:${row.id}`, "SHARE_OPENED", "report", row.report_id, { audience: row.audience, versionServed: doc.versionNo });
      return format === "json" ? { contentType: "application/json", body: Buffer.from(JSON.stringify({ document: doc })) } : { contentType: "text/html; charset=utf-8", body: Buffer.from(sealedHtml(doc)) };
    });
  }

  /** S21: the released report document for a caller already authorised by its own rule (the referrer portal link); NOT_FOUND unless released. */
  async function releasedReportDocument(orgId: string, reportId: string, actor: string) {
    return db.tenant(orgId, async (c) => {
      const doc = await buildDoc(c, orgId, reportId).catch((e) => { if ((e as DomainError).code === "REPORT_NOT_RELEASED") throw new DomainError("NOT_FOUND", "report"); throw e; });
      await audit(c, orgId, actor, "REFERRER_REPORT_READ", "report", reportId);
      return doc;
    });
  }

  // ================= Patient app: released reports, document, images =================
  async function patientReportOwned(c: Tx, p: Principal, reportId: string) {
    requireRole(p, "PATIENT"); if (!p.patientKey) throw new DomainError("FORBIDDEN", "no patient identity");
    const { report, version } = await loadReport(c, reportId);
    if (report.patient_key !== p.patientKey) throw new DomainError("NOT_FOUND", "report");
    return { report, version };
  }
  async function patientReport(p: Principal, reportId: string) {
    return db.tenant(p.orgId, async (c) => {
      await patientReportOwned(c, p, reportId);
      const doc = await buildDoc(c, p.orgId, reportId).catch((e) => { if ((e as DomainError).code === "REPORT_NOT_RELEASED") throw new DomainError("NOT_FOUND", "report"); throw e; });
      const policy = (await c.query("select value from config_versions where org_id=$1 and key='release_policy' order by version desc limit 1", [p.orgId])).rows[0]?.value ?? {};
      await audit(c, p.orgId, p.userId, "PATIENT_REPORT_READ", "report", reportId);
      return { document: doc, imagesAvailable: !!policy.patientImages && !!(await c.query("select 1 from study_refs s join reports r on r.exam_id=s.exam_id where r.id=$1 and s.reconciliation='MATCHED'", [reportId])).rowCount };
    });
  }
  async function patientDocument(p: Principal, reportId: string) {
    return db.tenant(p.orgId, async (c) => { await patientReportOwned(c, p, reportId); const doc = await buildDoc(c, p.orgId, reportId).catch(() => { throw new DomainError("NOT_FOUND", "report"); }); await audit(c, p.orgId, p.userId, "PATIENT_DOCUMENT_READ", "report", reportId); return { contentType: "text/html; charset=utf-8", body: Buffer.from(sealedHtml(doc)) }; });
  }
  /** Image access for the patient themself, only when the centre allows it (release_policy.patientImages) and the report is released. Same short-lived, study-bound, read-only token as staff. */
  async function patientImageAccess(p: Principal, reportId: string) {
    return db.tenant(p.orgId, async (c) => {
      const { report, version } = await patientReportOwned(c, p, reportId);
      if (version.state.state !== "RELEASED") throw new DomainError("NOT_FOUND", "report");
      const policy = (await c.query("select value from config_versions where org_id=$1 and key='release_policy' order by version desc limit 1", [p.orgId])).rows[0]?.value ?? {};
      if (!policy.patientImages) throw new DomainError("FEATURE_DISABLED", "this centre does not offer images in the patient app");
      const st = (await c.query("select study_instance_uid from study_refs where exam_id=$1 and reconciliation='MATCHED'", [report.exam_id])).rows[0]; if (!st) throw new DomainError("NO_STUDY", "no images for this report");
      const body = Buffer.from(JSON.stringify({ o: p.orgId, u: p.userId, s: st.study_instance_uid, exp: Date.parse(d.now()) + 300_000 })).toString("base64url");
      await audit(c, p.orgId, p.userId, "PATIENT_IMAGE_ACCESS_ISSUED", "report", reportId);
      return { token: `${body}.${createHmac("sha256", d.imageSecret).update(body).digest("base64url")}`, expiresInSeconds: 300, studyUid: st.study_instance_uid };
    });
  }
  async function patientReportList(p: Principal) {
    requireRole(p, "PATIENT"); if (!p.patientKey) throw new DomainError("FORBIDDEN", "no patient identity");
    return db.tenant(p.orgId, async (c) => (await c.query("select distinct on (v.report_id) v.report_id, v.version_no, v.state, e.accession, e.modality, (v.data->'seal'->>'signedAt') signed_at from report_versions v join reports r on r.id=v.report_id join exams e on e.id=r.exam_id where e.patient_key=$1 and v.state in ('RELEASED','SUPERSEDED') order by v.report_id, v.version_no desc", [p.patientKey])).rows);
  }

  // ================= Billing (charge items, invoices, export) =================
  async function listCharges(p: Principal, status?: string) {
    requirePermission(p, "radiology.finance.view");
    return db.tenant(p.orgId, async (c) => (await c.query("select id, exam_id, booking_id, code, description, amount_minor, payer, status, invoice_id, void_reason, created_at from charge_items where ($1::text is null or status=$1) order by created_at desc limit 500", [status ?? null])).rows);
  }
  async function voidCharge(p: Principal, chargeId: string, reason: string) {
    requirePermission(p, "radiology.finance.view"); if (!reason?.trim()) throw new DomainError("REASON_REQUIRED", "a void needs a reason");
    return db.tenant(p.orgId, async (c) => {
      const ch = nf((await c.query("select * from charge_items where id=$1 for update", [chargeId])).rows[0], "charge");
      if (ch.status !== "CAPTURED") throw new DomainError("INVALID_TRANSITION", `charge is ${ch.status}`);
      await c.query("update charge_items set status='VOIDED', void_reason=$2 where id=$1", [chargeId, reason]); await audit(c, p.orgId, p.userId, "CHARGE_VOIDED", "charge", chargeId, { reason });
      await postMirror(c, p.orgId, `charge:${chargeId}`, { postingKey: `charge:${chargeId}:void`, kind: "CHARGE_VOID" }); // E31: a void mirrors its charge
      return { status: "VOIDED" };
    });
  }
  async function issueInvoice(p: Principal, bookingId: string) {
    requirePermission(p, "radiology.finance.view");
    return db.tenant(p.orgId, async (c) => {
      const prev = (await c.query("select * from invoices where booking_id=$1", [bookingId])).rows[0];
      if (prev) return { invoiceId: prev.id, number: prev.number, totalMinor: Number(prev.total_minor), replayed: true };
      const items = (await c.query("select * from charge_items where booking_id=$1 and status='CAPTURED' for update", [bookingId])).rows;
      if (!items.length) throw new DomainError("NO_CHARGES", "nothing to invoice for this booking");
      const bk = nf((await c.query("select patient_key from bookings where id=$1", [bookingId])).rows[0], "booking");
      const o = (await c.query("update organizations set invoice_seq=invoice_seq+1 where id=$1 returning org_code, invoice_seq", [p.orgId])).rows[0];
      const number = `${o.org_code}-${d.now().slice(0, 4)}-${String(o.invoice_seq).padStart(6, "0")}`; const id = randomUUID();
      const total = items.reduce((s: number, x: Row) => s + Number(x.amount_minor), 0);
      await c.query("insert into invoices(id,org_id,number,booking_id,patient_key,total_minor,issued_by) values($1,$2,$3,$4,$5,$6,$7)", [id, p.orgId, number, bookingId, bk.patient_key, total, p.userId]);
      await c.query("update charge_items set status='INVOICED', invoice_id=$2 where booking_id=$1 and status='CAPTURED'", [bookingId, id]);
      await audit(c, p.orgId, p.userId, "INVOICE_ISSUED", "invoice", id, { number, totalMinor: total }); return { invoiceId: id, number, totalMinor: total, replayed: false };
    });
  }
  async function listInvoices(p: Principal) { requirePermission(p, "radiology.finance.view"); return db.tenant(p.orgId, async (c) => (await c.query("select id, number, booking_id, total_minor, status, issued_at from invoices order by issued_at desc limit 500")).rows); }
  /** Accounting export: ids and amounts only, no patient names. */
  async function exportChargesCsv(p: Principal) {
    requirePermission(p, "radiology.finance.view");
    return db.tenant(p.orgId, async (c) => {
      const rows = (await c.query("select ch.created_at, e.accession, ch.code, ch.amount_minor, ch.payer, ch.status, i.number invoice from charge_items ch join exams e on e.id=ch.exam_id left join invoices i on i.id=ch.invoice_id order by ch.created_at")).rows;
      const esc = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      await audit(c, p.orgId, p.userId, "CHARGES_EXPORTED", "charge", "csv", { rows: rows.length });
      return "date,accession,code,amount_minor,payer,status,invoice\n" + rows.map((r: Row) => [new Date(r.created_at).toISOString(), r.accession, r.code, r.amount_minor, r.payer, r.status, r.invoice].map(esc).join(",")).join("\n") + "\n";
    });
  }

  // ================= Modality worklist (MWL) and MPPS =================
  const studyUidFor = (orgId: string, accession: string) => `2.25.${BigInt("0x" + sha(`${orgId}:${accession}`).slice(0, 30)).toString()}`;
  async function setAeTitle(p: Principal, equipmentId: string, aeTitle: string) {
    requirePermission(p, "radiology.equipment.manage");
    if (!/^[A-Za-z0-9_.-]{1,16}$/.test(aeTitle ?? "")) throw new DomainError("INVALID_AE_TITLE", "AE title is 1 to 16 letters, digits, _ . -");
    return db.tenant(p.orgId, async (c) => { nf((await c.query("update equipment set ae_title=$2 where id=$1 returning id", [equipmentId, aeTitle])).rows[0], "equipment"); await audit(c, p.orgId, p.userId, "AE_TITLE_SET", "equipment", equipmentId, { aeTitle }); return { equipmentId, aeTitle }; });
  }
  /** What a modality (through the Edge Gateway) would receive from its worklist: scheduled examinations on this machine for the day. Network DICOM (C-FIND SCP) lives in the gateway; this is the data and the DICOM item bytes. */
  async function modalityWorklist(p: Principal, equipmentId: string, date: string) {
    requirePermission(p, "radiology.gateway");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new DomainError("DATE_INVALID", "date must be YYYY-MM-DD");
    return db.tenant(p.orgId, async (c) => {
      const eq = nf((await c.query("select id, name, ae_title from equipment where id=$1", [equipmentId])).rows[0], "equipment");
      if (!eq.ae_title) throw new DomainError("AE_TITLE_REQUIRED", "set the DICOM AE title of this machine first");
      const rows = (await c.query("select e.accession, e.modality, b.starts_at, pt.full_name, pt.dob, pt.patient_key, s.name_en, s.code from exams e join bookings b on b.id=e.booking_id join services s on s.id=b.service_id join patients pt on pt.patient_key=e.patient_key where e.equipment_id=$1 and e.state='SCHEDULED_ON_EQUIPMENT' and b.starts_at >= ($2::date::timestamp at time zone (select timezone from organizations where id=e.org_id)) and b.starts_at < (($2::date + 1)::timestamp at time zone (select timezone from organizations where id=e.org_id)) order by b.starts_at", [equipmentId, date])).rows;
      const items = rows.map((r: Row) => {
        const parts = String(r.full_name).trim().split(/\s+/); const family = (parts.length > 1 ? parts[parts.length - 1] : parts[0]) ?? ""; const given = parts.slice(0, -1).join(" ");
        const w = buildWorklistItem({ accessionNumber: r.accession, patientId: r.patient_key, patientName: given ? `${family}^${given}` : family, patientBirthDate: new Date(r.dob).toISOString().slice(0, 10).replace(/-/g, ""), modality: (MODALITIES as any)[r.modality].dicomCode, scheduledStartIso: new Date(r.starts_at).toISOString(), scheduledStationAet: eq.ae_title, scheduledStationName: eq.name, requestedProcedureId: r.code.slice(0, 16), procedureDescription: r.name_en, studyInstanceUid: studyUidFor(p.orgId, r.accession) });
        return { accession: r.accession, patientId: r.patient_key, patientName: r.full_name, scheduledStart: new Date(r.starts_at).toISOString(), procedure: r.name_en, studyInstanceUid: w.studyInstanceUid, fileName: w.fileName, dicomBase64: w.bytes.toString("base64") };
      });
      await audit(c, p.orgId, p.userId, "MWL_QUERIED", "equipment", equipmentId, { date, count: items.length });
      return { equipmentId, aeTitle: eq.ae_title, date, items };
    });
  }
  /** R07: whether the edge gateway may run its DICOM listener for this organisation (launch-locked flag with gate evidence). */
  async function gatewayListenerStatus(p: Principal) { requirePermission(p, "radiology.gateway"); return db.tenant(p.orgId, async (c) => ({ enabled: await flagOn(c, p.orgId, "radiology.edge_gateway") })); }
  /** MPPS from the gateway. Never bypasses a safety gate: it can complete or discontinue an acquisition that a human started; an "IN PROGRESS" step for an exam nobody started is recorded and flagged, not started. */
  async function applyMpps(p: Principal, msg: MppsMessage) {
    requirePermission(p, "radiology.gateway");
    let ev; try { ev = mppsToExamEvent(msg); } catch (e) { throw new DomainError("MPPS_INVALID", (e as Error).message); }
    return db.tenant(p.orgId, async (c) => {
      const ex = (await c.query("select id, state, equipment_id from exams where accession=$1", [msg.accessionNumber])).rows[0];
      if (!ex) throw new DomainError("NOT_FOUND", "examination for this accession");
      const fresh = await c.query("insert into mpps_messages(org_id,sop_instance_uid,status,accession,outcome) values($1,$2,$3,$4,'RECEIVED') on conflict do nothing", [p.orgId, msg.sopInstanceUid, msg.status, msg.accessionNumber]);
      if (!fresh.rowCount) return { outcome: "REPLAYED", examState: ex.state };
      let outcome = "NO_CHANGE";
      if (ev.event === "start") outcome = ex.state === "IN_PROGRESS" ? "NO_CHANGE" : ex.state === "SCHEDULED_ON_EQUIPMENT" ? "NEEDS_HUMAN_START" : "IGNORED_STATE";
      await audit(c, p.orgId, p.userId, "MPPS_RECEIVED", "exam", ex.id, { status: msg.status, outcome });
      await c.query("update mpps_messages set outcome=$4 where org_id=$1 and sop_instance_uid=$2 and status=$3", [p.orgId, msg.sopInstanceUid, msg.status, outcome]);
      return { outcome, examState: ex.state, examId: ex.id, finish: ev.event === "start" ? null : ev.outcome! };
    }).then(async (r: any) => {
      if (!r.finish) return { outcome: r.outcome, examState: r.examState };
      if (r.examState !== "IN_PROGRESS") { await db.tenant(p.orgId, (c) => c.query("update mpps_messages set outcome='IGNORED_STATE' where org_id=$1 and sop_instance_uid=$2 and status=$3", [p.orgId, msg.sopInstanceUid, msg.status])); return { outcome: "IGNORED_STATE", examState: r.examState }; }
      const out = await hooks.completeAcquisition({ ...p, permissions: [...p.permissions, "radiology.acquire"], departmentIds: "*" }, r.examId, r.finish);
      await db.tenant(p.orgId, (c) => c.query("update mpps_messages set outcome='APPLIED' where org_id=$1 and sop_instance_uid=$2 and status=$3", [p.orgId, msg.sopInstanceUid, msg.status]));
      return { outcome: "APPLIED", examState: out.state };
    });
  }

  // ================= KPIs =================
  async function kpis(p: Principal, from: string, to: string) {
    requirePermission(p, "radiology.admin");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new DomainError("DATE_INVALID", "from and to must be YYYY-MM-DD, from not after to");
    const a = `${from}T00:00:00Z`, b = `${to}T23:59:59.999Z`;
    return db.tenant(p.orgId, async (c) => {
      const volume = (await c.query("select modality, count(*)::int exams from exams where created_at between $1 and $2 group by 1 order by 1", [a, b])).rows;
      const bk = (await c.query("select count(*)::int total, count(*) filter (where state='NO_SHOW')::int no_show, count(*) filter (where state in ('CANCELLED','REJECTED'))::int cancelled from bookings where created_at between $1 and $2", [a, b])).rows[0];
      const tat = (await c.query("select e.modality, count(*)::int n, round((percentile_cont(0.5) within group (order by extract(epoch from (a.at - e.created_at))/60))::numeric,1) median_minutes, round((percentile_cont(0.9) within group (order by extract(epoch from (a.at - e.created_at))/60))::numeric,1) p90_minutes from audit_log a join reports r on r.id=a.entity_id join exams e on e.id=r.exam_id where a.action='REPORT_RELEASED' and a.at between $1 and $2 group by 1 order by 1", [a, b])).rows;
      const crit = (await c.query("select count(*)::int total, count(*) filter (where not acknowledged)::int unacknowledged, round(avg(extract(epoch from ((data->>'acknowledgedAt')::timestamptz - (data->>'raisedAt')::timestamptz))/60) filter (where acknowledged)::numeric,1) avg_ack_minutes from critical_findings where (data->>'raisedAt')::timestamptz between $1 and $2", [a, b])).rows[0];
      const util = (await c.query("select e.id equipment_id, e.name, coalesce(round(sum(extract(epoch from (upper(s.during)-lower(s.during)))/60)::numeric),0)::int booked_minutes from equipment e left join equipment_slots s on s.equipment_id=e.id and s.active and s.during && tstzrange($1::timestamptz,$2::timestamptz) group by 1,2 order by 2", [a, b])).rows;
      const rev = (await c.query("select coalesce(sum(amount_minor) filter (where status<>'VOIDED'),0)::bigint billed_minor from charge_items where created_at between $1 and $2", [a, b])).rows[0];
      return { from, to, volume, bookings: { ...bk, noShowRate: bk.total ? Math.round((bk.no_show / bk.total) * 1000) / 1000 : 0 }, turnaround: tat, critical: crit, utilisation: util, billedMinor: Number(rev.billed_minor) };
    });
  }

  /**
   * Exams created per day in the centre's own time zone for the last `days` days and the same number of days before (the management dashboard chart).
   * Read-only over existing rows, this organisation only, nothing estimated: a day with no exams is a real zero. Timestamps are converted from UTC to the
   * centre's zone before the day is taken, so an exam at 23:30 local is counted on its local day.
   */
  async function kpisDaily(p: Principal, daysRaw?: string) {
    requirePermission(p, "radiology.admin");
    const days = Math.min(30, Math.max(7, Math.round(Number(daysRaw) || 14)));
    return db.tenant(p.orgId, async (c) => {
      const tz = ((await c.query("select timezone from organizations where id=$1", [p.orgId])).rows[0]?.timezone as string | undefined) || "Africa/Cairo";
      const rows = (await c.query(
        "with t as (select (now() at time zone $1)::date today), d as (select generate_series(t.today - ($2::int * 2 - 1), t.today, interval '1 day')::date dd from t) select to_char(d.dd,'YYYY-MM-DD') as day, (select count(*)::int from exams e where (e.created_at at time zone $1)::date = d.dd) as n from d order by d.dd",
        [tz, days])).rows as { day: string; n: number }[];
      const mod = (await c.query(
        "with t as (select (now() at time zone $1)::date today) select e.modality, count(*)::int exams from exams e, t where (e.created_at at time zone $1)::date between t.today - ($2::int - 1) and t.today group by 1 order by 2 desc, 1",
        [tz, days])).rows as { modality: string; exams: number }[];
      return { days, timezone: tz, labels: rows.slice(days).map((r) => r.day), exams: rows.slice(days).map((r) => r.n), previous: rows.slice(0, days).map((r) => r.n), byModality: mod };
    });
  }

  // ================= Notifications (transactional queue, retry with backoff, dead letter) =================
  async function queueNotification(c: Tx, orgId: string, n: { key: string; recipient: string; template: string; channel: "PUSH" | "SMS" | "EMAIL"; data?: Record<string, string> }) {
    await c.query("insert into notifications_log(org_id,idempotency_key,recipient,template,channel,data) values($1,$2,$3,$4,$5,$6) on conflict (idempotency_key) do nothing", [orgId, n.key, n.recipient, n.template, n.channel, JSON.stringify(n.data ?? {})]);
  }
  /** Runs inside the release transaction: issues the public verification code and queues the patient notification. Nothing external is called here. */
  async function onReportReleased(c: Tx, p: Principal, r: { reportId: string; versionNo: number; examId: string }) {
    const v = (await c.query("select data from report_versions where report_id=$1 and version_no=$2", [r.reportId, r.versionNo])).rows[0].data as ReportVersion;
    await ensureVerification(c, p.orgId, v);
    const policy = (await c.query("select value from config_versions where org_id=$1 and key='release_policy' order by version desc limit 1", [p.orgId])).rows[0]?.value ?? {};
    if (policy.notifyPatient === false) return;
    const ex = (await c.query("select patient_key from exams where id=$1", [r.examId])).rows[0];
    await queueNotification(c, p.orgId, { key: `rpt-ready:${r.reportId}:${r.versionNo}`, recipient: `pt-${ex.patient_key}`, template: "radiology_report_ready", channel: "PUSH", data: { reportId: r.reportId } });
  }
  async function notifyTick(): Promise<{ sent: number; failed: number; dead: number }> {
    const out = { sent: 0, failed: 0, dead: 0 }; const now = d.now();
    const rows = await db.system(async (c) => (await c.query("select id, org_id, idempotency_key, recipient, template, channel, data, attempts from notifications_log where status='PENDING' and next_attempt_at <= $1 order by id limit 100", [now])).rows);
    for (const r of rows) {
      try {
        const res = await d.notify.send({ idempotencyKey: r.idempotency_key, recipientUserId: r.recipient, template: r.template, channel: r.channel, data: r.data, orgId: r.org_id });
        if (!res.delivered) throw new Error("not delivered");
        await db.system((c) => c.query("update notifications_log set status='SENT', attempts=attempts+1, last_error=null where id=$1", [r.id])); out.sent++;
      } catch (e) {
        const attempts = r.attempts + 1; const dead = attempts >= 6;
        await db.system((c) => c.query("update notifications_log set attempts=$2, status=$3, next_attempt_at=$4, last_error=$5 where id=$1", [r.id, attempts, dead ? "DEAD" : "PENDING", new Date(Date.parse(now) + Math.min(2 ** attempts * 60_000, 3_600_000)), String((e as Error).message).slice(0, 200)]));
        dead ? out.dead++ : out.failed++;
      }
    }
    return out;
  }
  /** Appointment reminders: confirmed bookings starting within 24 hours, once each. */
  async function reminderTick(): Promise<{ queued: number }> {
    const now = d.now(); let queued = 0;
    const rows = await db.system(async (c) => (await c.query("select id, org_id, patient_key from bookings where state='CONFIRMED' and starts_at > $1::timestamptz and starts_at <= $1::timestamptz + interval '24 hours'", [now])).rows);
    for (const r of rows) await db.tenant(r.org_id, async (c) => { const x = await c.query("insert into notifications_log(org_id,idempotency_key,recipient,template,channel,data) values($1,$2,$3,'radiology_appointment_reminder','PUSH',$4) on conflict (idempotency_key) do nothing", [r.org_id, `reminder:${r.id}`, `pt-${r.patient_key}`, JSON.stringify({ bookingId: r.id })]); queued += x.rowCount ?? 0; });
    return { queued };
  }
  async function notificationStatus(p: Principal) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => ({ counts: (await c.query("select status, count(*)::int n from notifications_log group by 1")).rows, dead: (await c.query("select idempotency_key, template, attempts, last_error from notifications_log where status='DEAD' order by id desc limit 50")).rows }));
  }

  // ================= Super-admin onboarding of a radiology organisation =================
  type Onboard = { id: string; name: string; orgCode: string; structure: "INDEPENDENT_ORGANIZATION" | "INTEGRATED_DEPARTMENT"; /** marketplace connection; the legacy wire field name is still accepted */ kiorly?: "CONNECTED" | "DISCONNECTED"; kiorex?: "CONNECTED" | "DISCONNECTED"; hostVerticals?: string[]; country?: string; branchName?: string; modalities: (keyof typeof PRESET)[]; equipmentAe?: Record<string, string>; releasePolicy?: { releaseRequiresPayment: boolean; peerReviewRequired: boolean; notifyPatient?: boolean; patientImages?: boolean }; enable?: { flags: string[]; gateEvidence: Record<string, string> } };
  /** One call creates a usable centre: organisation, branch, department, a service and a machine per chosen modality, release policy, built-in report templates. Flags stay OFF unless enable is given with gate evidence. */
  async function onboardOrganization(p: Principal, i: Onboard) {
    requireRole(p, "KIORLY_ADMIN");
    if (!Array.isArray(i.modalities) || !i.modalities.length || i.modalities.some((m) => !(m in PRESET))) throw new DomainError("INVALID_ONBOARDING", `modalities must be a non-empty list of ${Object.keys(PRESET).join(", ")}`);
    const connection = i.kiorly ?? i.kiorex;
    if (connection !== "CONNECTED" && connection !== "DISCONNECTED") throw new DomainError("INVALID_ONBOARDING", "kiorly must be CONNECTED or DISCONNECTED");
    // the shared framework still uses the legacy input name (a package contract outside this repository); only the wire name here is renamed, additively
    await setup.provisionOrganization(p, { id: i.id, name: i.name, orgCode: i.orgCode, structure: i.structure, kiorex: connection, hostVerticals: i.hostVerticals, country: i.country });
    const adm: Principal = { userId: p.userId, orgId: i.id, role: "STAFF", permissions: ["radiology.admin", "radiology.equipment.manage", "radiology.view"], departmentIds: "*" };
    const branchId = `${i.id}_b1`, deptId = `${i.id}_d1`;
    await setup.addBranch(adm, { id: branchId, name: i.branchName ?? "Main branch" });
    await setup.addDepartment(adm, { id: deptId, branchId, type: "radiology", name: "Radiology" });
    const created: { services: string[]; equipment: string[] } = { services: [], equipment: [] };
    for (const m of i.modalities) {
      const pr = PRESET[m]; const sid = `${i.id}_svc_${m.toLowerCase()}`, eid = `${i.id}_eq_${m.toLowerCase()}`;
      await setup.addService(adm, { id: sid, departmentId: deptId, modality: m, code: `${m}-STD`, nameEn: pr.en, nameAr: pr.ar, priceMinor: pr.price });
      await setup.addEquipment(adm, { id: eid, branchId, name: `${pr.en} 1`, modalities: [m], turnaroundMinutes: Math.round(pr.minutes / 3) });
      if (i.equipmentAe?.[m]) await setAeTitle(adm, eid, i.equipmentAe[m]!);
      created.services.push(sid); created.equipment.push(eid);
    }
    await setup.setConfig(adm, "release_policy", i.releasePolicy ?? { releaseRequiresPayment: false, peerReviewRequired: false, notifyPatient: true, patientImages: false }, "onboarding defaults");
    await setup.setConfig({ ...adm, role: "KIORLY_ADMIN" }, "entitlements", ["radiology.access"], "onboarding: subscription entitlement");
    await db.tenant(i.id, async (c) => {
      for (const t of BUILTIN_TEMPLATES.filter((x) => i.modalities.includes(x.modality as keyof typeof PRESET))) for (const lang of ["en", "ar"] as const) {
        const [n, tech, f, im] = t[lang]; await c.query("insert into report_templates(id,org_id,modality,name_en,name_ar,language,technique,findings,impression,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [randomUUID(), i.id, t.modality, lang === "en" ? n : t.en[0], lang === "ar" ? n : t.ar[0], lang, tech, f, im, p.userId]);
      }
    });
    if (i.enable?.flags?.length) await setup.setConfig({ ...adm, role: "KIORLY_ADMIN" }, "flags", { enabled: i.enable.flags, gateEvidence: i.enable.gateEvidence ?? {} }, "onboarding: enable");
    return { organizationId: i.id, branchId, departmentId: deptId, ...created, flagsEnabled: i.enable?.flags ?? [] };
  }

  // ================= Read models for the web and staff apps, ops =================
  async function sealedDocumentJson(p: Principal, reportId: string) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => { const dep = nf((await c.query("select e.department_id from reports r join exams e on e.id=r.exam_id where r.id=$1", [reportId])).rows[0], "report"); requirePermission(p, "radiology.view", dep.department_id); const doc = await buildDoc(c, p.orgId, reportId); await audit(c, p.orgId, p.userId, "SEALED_DOCUMENT_READ", "report", reportId, { format: "json", versionNo: doc.versionNo }); return { document: doc }; });
  }
  const depOf = (p: Principal) => (p.departmentIds === "*" ? null : p.departmentIds);
  async function examDetail(p: Principal, examId: string) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => {
      const e = nf((await c.query("select * from exams where id=$1", [examId])).rows[0], "exam"); requirePermission(p, "radiology.view", e.department_id);
      const pt = (await c.query("select full_name, dob from patients where patient_key=$1", [e.patient_key])).rows[0];
      const bk = (await c.query("select b.starts_at, b.ends_at, b.referral_id, s.name_en procedure, s.code from bookings b join services s on s.id=b.service_id where b.id=$1", [e.booking_id])).rows[0];
      const rep = (await c.query("select r.id, r.assignee, v.state, v.version_no from reports r join report_versions v on v.report_id=r.id and v.version_no=r.current_version where r.exam_id=$1", [examId])).rows[0];
      const st = (await c.query("select study_instance_uid, instance_count, reconciliation from study_refs where exam_id=$1", [examId])).rows[0];
      const ch = (await c.query("select amount_minor, status from charge_items where exam_id=$1", [examId])).rows[0];
      const pay = (await c.query("select state from payments where booking_id=$1", [e.booking_id])).rows[0];
      await audit(c, p.orgId, p.userId, "EXAM_READ", "exam", examId);
      return { examId, accession: e.accession, modality: e.modality, state: e.state, identityConfirmed: e.identity_confirmed, screening: e.screening?.decision ?? null, equipmentId: e.equipment_id,
        patient: pt ? { name: pt.full_name, dob: new Date(pt.dob).toISOString().slice(0, 10) } : null, booking: bk ? { startsAt: bk.starts_at, endsAt: bk.ends_at, procedure: bk.procedure, code: bk.code, referralId: bk.referral_id } : null,
        report: rep ? { reportId: rep.id, assignee: rep.assignee, state: rep.state, versionNo: rep.version_no } : null, study: st ? { instanceCount: st.instance_count, reconciliation: st.reconciliation } : null, charge: ch ? { amountMinor: Number(ch.amount_minor), status: ch.status } : null, payment: pay?.state ?? null };
    });
  }
  async function listExams(p: Principal, state?: string) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => (await c.query("select e.id, e.accession, e.modality, e.state, e.created_at, pt.full_name patient_name, (select r.id from reports r where r.exam_id=e.id) report_id from exams e left join patients pt on pt.patient_key=e.patient_key where ($1::text is null or e.state=$1) and ($2::text[] is null or e.department_id = any($2)) order by e.created_at desc limit 200", [state ?? null, depOf(p)])).rows);
  }
  async function listBookings(p: Principal, date: string) {
    requirePermission(p, "radiology.register");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new DomainError("DATE_INVALID", "date must be YYYY-MM-DD");
    return db.tenant(p.orgId, async (c) => (await c.query("select b.id, b.state, b.modality, b.starts_at, b.ends_at, to_char(b.starts_at at time zone (select timezone from organizations where id=b.org_id), 'HH24:MI') starts_local, to_char(b.ends_at at time zone (select timezone from organizations where id=b.org_id), 'HH24:MI') ends_local, b.channel, s.name_en procedure, pt.full_name patient_name, sl.equipment_id, eq.name equipment_name, (select e.id from exams e where e.booking_id=b.id) exam_id from bookings b join services s on s.id=b.service_id left join patients pt on pt.patient_key=b.patient_key left join equipment_slots sl on sl.booking_id=b.id and sl.active left join equipment eq on eq.id=sl.equipment_id where b.starts_at >= ($1::date::timestamp at time zone (select timezone from organizations where id=b.org_id)) and b.starts_at < (($1::date + 1)::timestamp at time zone (select timezone from organizations where id=b.org_id)) and ($2::text[] is null or b.department_id = any($2)) order by b.starts_at", [date, depOf(p)])).rows);
  }
  async function listCritical(p: Principal) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => (await c.query("select cf.id, cf.report_id, cf.acknowledged, cf.data->>'description' description, cf.data->>'raisedAt' raised_at, cf.data->>'responsibleClinicianId' responsible, cf.data->>'acknowledgedAt' acknowledged_at, coalesce((cf.data->>'escalatedToLevel')::int,0) level, (coalesce((cf.data->>'manualFallbackRequired')::boolean,false) or cf.data ? 'deliveryStalledAtLevel') manual_fallback, e.accession from critical_findings cf join reports r on r.id=cf.report_id join exams e on e.id=r.exam_id order by cf.acknowledged, cf.data->>'raisedAt' desc limit 100")).rows);
  }
  async function catalog(p: Principal) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => ({
      services: (await c.query("select s.id, s.modality, s.code, s.name_en, s.name_ar, s.price_minor, s.department_id from services s order by s.modality, s.code")).rows,
      equipment: (await c.query("select id, branch_id, name, modalities, status, ae_title, turnaround_minutes from equipment order by name")).rows,
      branches: (await c.query("select id, name, licence_no, to_char(licence_valid_until,'YYYY-MM-DD') licence_valid_until, radiation_licence_no, to_char(radiation_licence_valid_until,'YYYY-MM-DD') radiation_licence_valid_until from branches order by name")).rows,
      timezone: (await c.query("select timezone from organizations where id=$1", [p.orgId])).rows[0]?.timezone ?? "UTC",
    }));
  }
  async function whoami(p: Principal) {
    const { org, kiorlyPay } = await db.tenant(p.orgId, async (c) => ({ org: (await c.query("select name, timezone from organizations where id=$1", [p.orgId])).rows[0], kiorlyPay: await flagOn(c, p.orgId, "radiology.kiorly_pay") }));
    return { userId: p.userId, role: p.role, clinicalRole: p.clinicalRole ?? null, permissions: p.permissions, org: { id: p.orgId, name: org?.name ?? p.orgId, timezone: org?.timezone ?? "UTC" }, kiorlyPay };
  }
  async function ready() { await db.system((c) => c.query("select 1")); }
  /** Aggregated, tenant-free operational gauges for monitoring. No identifiers, no PHI. */
  async function opsGauges() {
    return db.system(async (c) => {
      const one = async (q: string) => Number((await c.query(q)).rows[0].n);
      return {
        outbox_pending: await one("select count(*) n from outbox where status='PENDING'"), outbox_dead: await one("select count(*) n from outbox where status='DEAD'"),
        notifications_pending: await one("select count(*) n from notifications_log where status='PENDING'"), notifications_dead: await one("select count(*) n from notifications_log where status='DEAD'"),
        critical_unacknowledged: await one("select count(*) n from critical_findings where acknowledged=false"),
        critical_manual_fallback: await one("select count(*) n from critical_findings where acknowledged=false and coalesce((data->>'manualFallbackRequired')::boolean,false)"),
        reports_in_review: await one("select count(*) n from report_versions where state='IN_REVIEW'"),
        exams_transfer_failed: await one("select count(*) n from exams where state='TRANSFER_FAILED'"),
      };
    });
  }

  return { gatewayListenerStatus, reassignReport, whoami, sealedDocumentJson, examDetail, listExams, listBookings, listCritical, catalog, ready, opsGauges, createTemplate, updateTemplate, listTemplates, applyTemplate, reviewReport, peerReviewQueue, requireApprovedReview, verifyReportPublic, sealedDocument, createShare, patientShare, listShares, revokeShare, openShare,
    patientReport, patientDocument, patientImageAccess, patientReportList, listCharges, voidCharge, issueInvoice, listInvoices, exportChargesCsv, setAeTitle, modalityWorklist, applyMpps, kpis, kpisDaily,
    onReportReleased, releasedReportDocument, notifyTick, reminderTick, notificationStatus, onboardOrganization, queueNotification };
}
