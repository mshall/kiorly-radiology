import { randomBytes, randomUUID } from "node:crypto";
import { DomainError, ingestInstance } from "@kiorly/radiology-domain";
import type { PacsAdapter } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Deps } from "./deps.ts";
import { requireFeature } from "./pacs-integration.ts";

/**
 * R06 outside imaging import: reception imports a study the patient brought (CD/DVD, or media from a referrer) before the consult, into the centre's own
 * PACS under an outside accession (X + 15 hex), after checking that the media belongs to the patient (identity method recorded) and with the patient's
 * consent reference. Instances arrive in batches (up to 50 per call, each checked against its declared SHA-256) and the import is completed or abandoned.
 * The DICOM header is stored as received (no tag rewriting here); the link to the patient is Radiology's own record, shown with the priors (R01) as
 * OUTSIDE. A study already imported, or one this centre acquired itself, is refused. Patient and referrer uploads through the app are a later step.
 * radiology.outside_import ON by default.
 */
export const FLAG_OUTSIDE = "radiology.outside_import";
const SOURCES = ["CD", "REFERRER", "OTHER_MEDIA"], IDENTITY = ["ID_DOCUMENT_CHECKED", "KNOWN_PATIENT_CONFIRMED", "REFERRER_LETTER_MATCHED"];
const UID = /^[0-9]+(\.[0-9]+)*$/;
const bad = (m: string) => new DomainError("INVALID_INPUT", m);

export function outsideImportApi(d: Deps) {
  const { db } = d;
  const pacsOf = (orgId: string): Promise<PacsAdapter> => (d.pacsFor ? d.pacsFor(orgId) : Promise.resolve(d.pacs)) as Promise<PacsAdapter>;
  const view = (r: Record<string, any>) => ({ id: r.id, patientKey: r.patient_key, accession: r.accession, source: r.source, originInstitution: r.origin_institution, studyDate: r.study_date ? new Date(r.study_date).toLocaleDateString("en-CA") : null,
    modality: r.modality, description: r.description, studyInstanceUid: r.study_instance_uid, state: r.state, instances: r.instance_count, duplicates: r.duplicate_count, startedAt: new Date(r.started_at).toISOString() });
  async function startOutsideImport(p: Principal, i: { patientKey?: unknown; source?: unknown; identityMethod?: unknown; consentRef?: unknown; studyInstanceUid?: unknown; modality?: unknown; originInstitution?: unknown; studyDate?: unknown; description?: unknown }) {
    requirePermission(p, "radiology.register");
    if (typeof i.patientKey !== "string" || !SOURCES.includes(i.source as string)) throw bad(`patientKey and source (${SOURCES.join(", ")}) are required`);
    if (!IDENTITY.includes(i.identityMethod as string)) throw new DomainError("IDENTITY_CHECK_REQUIRED", `record how the media was matched to the patient: ${IDENTITY.join(", ")}`);
    if (typeof i.consentRef !== "string" || !i.consentRef.trim()) throw new DomainError("CONSENT_REQUIRED", "the patient's consent to import the study is required");
    if (typeof i.studyInstanceUid !== "string" || !UID.test(i.studyInstanceUid) || i.studyInstanceUid.length > 64) throw bad("studyInstanceUid must be a DICOM UID");
    if (typeof i.modality !== "string" || !/^[A-Z]{2,4}$/.test(i.modality)) throw bad("modality is a DICOM modality code (e.g. CT, MR, US)");
    if (i.studyDate !== undefined && (typeof i.studyDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(i.studyDate))) throw bad("studyDate is YYYY-MM-DD");
    const txt = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_OUTSIDE);
      if (!(await c.query("select 1 from patients where patient_key=$1", [i.patientKey])).rowCount) throw new DomainError("NOT_FOUND", "patient");
      if ((await c.query("select 1 from study_refs where org_id=$1 and study_instance_uid=$2", [p.orgId, i.studyInstanceUid])).rowCount) throw new DomainError("STUDY_IS_LOCAL", "this study was acquired here; it is not an outside study");
      const id = randomUUID(), accession = `X${randomBytes(8).toString("hex").slice(0, 15).toUpperCase()}`;
      try {
        await c.query("insert into outside_studies(org_id,id,patient_key,accession,source,origin_institution,study_date,modality,description,study_instance_uid,identity_method,consent_ref,state,started_by,started_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'IMPORTING',$13,$14)",
          [p.orgId, id, i.patientKey, accession, i.source, txt(i.originInstitution, 120), i.studyDate ?? null, i.modality, txt(i.description, 200), i.studyInstanceUid, i.identityMethod, (i.consentRef as string).trim(), p.userId, d.now()]);
      } catch (e) { if ((e as { code?: string }).code === "23505") throw new DomainError("DUPLICATE", "this study was already imported"); throw e; }
      await audit(c, p.orgId, p.userId, "OUTSIDE_IMPORT_STARTED", "patient", i.patientKey as string, { importId: id, source: i.source, identityMethod: i.identityMethod });
      return { importId: id, accession };
    });
  }
  /** A batch of up to 50 instances (base64 bytes, declared SHA-256). Re-sending an instance is a duplicate, not an error. */
  async function addOutsideInstances(p: Principal, importId: string, i: { seriesInstanceUid?: unknown; instances?: unknown }) {
    requirePermission(p, "radiology.register");
    if (typeof i.seriesInstanceUid !== "string" || !UID.test(i.seriesInstanceUid)) throw bad("seriesInstanceUid must be a DICOM UID");
    const list = i.instances as { sopInstanceUid?: unknown; bytes?: unknown; declaredSha256?: unknown }[];
    if (!Array.isArray(list) || !list.length || list.length > 50) throw bad("1 to 50 instances per batch");
    for (const x of list) if (typeof x.sopInstanceUid !== "string" || !UID.test(x.sopInstanceUid) || typeof x.bytes !== "string" || typeof x.declaredSha256 !== "string") throw bad("each instance has sopInstanceUid, bytes (base64) and declaredSha256");
    const imp = await db.tenant(p.orgId, async (c) => { await requireFeature(c, p.orgId, FLAG_OUTSIDE); return (await c.query("select * from outside_studies where org_id=$1 and id=$2", [p.orgId, importId])).rows[0]; });
    if (!imp) throw new DomainError("NOT_FOUND", "import");
    if (imp.state !== "IMPORTING") throw new DomainError("INVALID_TRANSITION", `the import is ${imp.state}`);
    const pacs = await pacsOf(p.orgId); let stored = 0, duplicate = 0;
    for (const x of list) {
      const r = await ingestInstance(pacs, Buffer.from(x.bytes as string, "base64"), { sopInstanceUid: x.sopInstanceUid as string, seriesInstanceUid: i.seriesInstanceUid, studyInstanceUid: imp.study_instance_uid, accessionNumber: imp.accession }, x.declaredSha256 as string);
      if (r.duplicate) duplicate++; else stored++;
    }
    return db.tenant(p.orgId, async (c) => {
      const u = (await c.query("update outside_studies set instance_count=instance_count+$3, duplicate_count=duplicate_count+$4 where org_id=$1 and id=$2 returning instance_count", [p.orgId, importId, stored, duplicate])).rows[0];
      return { importId, stored, duplicate, total: u.instance_count as number };
    });
  }
  async function finishOutsideImport(p: Principal, importId: string, i: { abandon?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.register");
    const abandon = i.abandon === true;
    if (abandon && (typeof i.reason !== "string" || i.reason.trim().length < 3)) throw new DomainError("REASON_REQUIRED", "abandoning an import needs a reason");
    return db.tenant(p.orgId, async (c) => {
      const r = (await c.query("select * from outside_studies where org_id=$1 and id=$2 for update", [p.orgId, importId])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "import");
      if (r.state !== "IMPORTING") throw new DomainError("INVALID_TRANSITION", `the import is ${r.state}`);
      if (!abandon && r.instance_count < 1) throw new DomainError("NO_INSTANCES", "nothing was imported yet");
      const u = (await c.query("update outside_studies set state=$3, completed_at=$4 where org_id=$1 and id=$2 returning *", [p.orgId, importId, abandon ? "ABANDONED" : "IMPORTED", d.now()])).rows[0];
      await audit(c, p.orgId, p.userId, abandon ? "OUTSIDE_IMPORT_ABANDONED" : "OUTSIDE_IMPORT_COMPLETED", "patient", r.patient_key, { importId, instances: r.instance_count, ...(abandon ? { reason: (i.reason as string).trim() } : {}) });
      return view(u);
    });
  }
  async function patientOutsideStudies(p: Principal, patientKey: string) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => ({ studies: (await c.query("select * from outside_studies where org_id=$1 and patient_key=$2 and state='IMPORTED' order by study_date desc nulls last, started_at desc", [p.orgId, patientKey])).rows.map(view) }));
  }
  return { startOutsideImport, addOutsideInstances, finishOutsideImport, patientOutsideStudies };
}
