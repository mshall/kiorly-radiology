import { randomBytes, randomUUID } from "node:crypto";
import { DomainError, ingestInstance } from "@kiorly/radiology-domain";
import type { PacsAdapter } from "@kiorly/radiology-domain";
import { decodePart10, str, tag } from "@kiorly/radiology-adapters";
import { requirePermission, requireRole } from "./auth.ts";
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
const EXTERNAL = ["PATIENT_UPLOAD", "REFERRER_UPLOAD"]; const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; const STORAGE_PREFIX = "1.2.840.10008.5.1.4.1.1.";
const UID = /^[0-9]+(\.[0-9]+)*$/;
const bad = (m: string) => new DomainError("INVALID_INPUT", m);

export function outsideImportApi(d: Deps) {
  const { db } = d;
  const pacsOf = (orgId: string): Promise<PacsAdapter> => (d.pacsFor ? d.pacsFor(orgId) : Promise.resolve(d.pacs)) as Promise<PacsAdapter>;
  const view = (r: Record<string, any>) => ({ id: r.id, patientKey: r.patient_key, accession: r.accession, source: r.source, originInstitution: r.origin_institution, studyDate: r.study_date ? new Date(r.study_date).toLocaleDateString("en-CA") : null,
    modality: r.modality, description: r.description, studyInstanceUid: r.study_instance_uid, state: r.state, instances: r.instance_count, duplicates: r.duplicate_count, startedAt: new Date(r.started_at).toISOString() });
  type StartIn = { patientKey?: unknown; source?: unknown; identityMethod?: unknown; consentRef?: unknown; studyInstanceUid?: unknown; modality?: unknown; originInstitution?: unknown; studyDate?: unknown; description?: unknown };
  async function startOutsideImport(p: Principal, i: { patientKey?: unknown; source?: unknown; identityMethod?: unknown; consentRef?: unknown; studyInstanceUid?: unknown; modality?: unknown; originInstitution?: unknown; studyDate?: unknown; description?: unknown }) {
    requirePermission(p, "radiology.register");
    if (typeof i.patientKey !== "string" || !SOURCES.includes(i.source as string)) throw bad(`patientKey and source (${SOURCES.join(", ")}) are required`);
    if (!IDENTITY.includes(i.identityMethod as string)) throw new DomainError("IDENTITY_CHECK_REQUIRED", `record how the media was matched to the patient: ${IDENTITY.join(", ")}`);
    return startCore(p.orgId, p.userId, "STAFF", i);
  }
  async function startCore(orgId: string, by: string, kind: "STAFF" | "PATIENT" | "REFERRER", i: StartIn) {
    if (typeof i.consentRef !== "string" || !i.consentRef.trim()) throw new DomainError("CONSENT_REQUIRED", "the patient's consent to import the study is required");
    if (typeof i.studyInstanceUid !== "string" || !UID.test(i.studyInstanceUid) || i.studyInstanceUid.length > 64) throw bad("studyInstanceUid must be a DICOM UID");
    if (typeof i.modality !== "string" || !/^[A-Z]{2,4}$/.test(i.modality)) throw bad("modality is a DICOM modality code (e.g. CT, MR, US)");
    if (i.studyDate !== undefined && (typeof i.studyDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(i.studyDate))) throw bad("studyDate is YYYY-MM-DD");
    const txt = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
    return db.tenant(orgId, async (c) => {
      await requireFeature(c, orgId, FLAG_OUTSIDE);
      if (!(await c.query("select 1 from patients where patient_key=$1", [i.patientKey])).rowCount) throw new DomainError("NOT_FOUND", "patient");
      if ((await c.query("select 1 from study_refs where org_id=$1 and study_instance_uid=$2", [orgId, i.studyInstanceUid])).rowCount) throw new DomainError("STUDY_IS_LOCAL", "this study was acquired here; it is not an outside study");
      const id = randomUUID(), accession = `X${randomBytes(8).toString("hex").slice(0, 15).toUpperCase()}`;
      try {
        await c.query("insert into outside_studies(org_id,id,patient_key,accession,source,origin_institution,study_date,modality,description,study_instance_uid,identity_method,consent_ref,state,started_by,started_at,uploaded_by_kind) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'IMPORTING',$13,$14,$15)",
          [orgId, id, i.patientKey, accession, i.source, txt(i.originInstitution, 120), i.studyDate ?? null, i.modality, txt(i.description, 200), i.studyInstanceUid, i.identityMethod, (i.consentRef as string).trim(), by, d.now(), kind]);
      } catch (e) { if ((e as { code?: string }).code === "23505") throw new DomainError("DUPLICATE", "this study was already imported"); throw e; }
      await audit(c, orgId, by, "OUTSIDE_IMPORT_STARTED", "patient", i.patientKey as string, { importId: id, source: i.source, identityMethod: i.identityMethod });
      return { importId: id, accession };
    });
  }
  /** A batch of up to 50 instances (base64 bytes, declared SHA-256). Re-sending an instance is a duplicate, not an error. */
  async function addOutsideInstances(p: Principal, importId: string, i: { seriesInstanceUid?: unknown; instances?: unknown }) {
    requirePermission(p, "radiology.register");
    return addCore(p.orgId, importId, i, null);
  }
  /** External uploads (patient, referrer): only the uploader's own import, each instance a readable DICOM of a storage class from the declared study, verified clean. */
  async function addCore(orgId: string, importId: string, i: { seriesInstanceUid?: unknown; instances?: unknown }, owner: { kind: "PATIENT" | "REFERRER"; by: string } | null) {
    if (typeof i.seriesInstanceUid !== "string" || !UID.test(i.seriesInstanceUid)) throw bad("seriesInstanceUid must be a DICOM UID");
    const list = i.instances as { sopInstanceUid?: unknown; bytes?: unknown; declaredSha256?: unknown }[];
    if (!Array.isArray(list) || !list.length || list.length > 50) throw bad("1 to 50 instances per batch");
    for (const x of list) if (typeof x.sopInstanceUid !== "string" || !UID.test(x.sopInstanceUid) || typeof x.bytes !== "string" || typeof x.declaredSha256 !== "string") throw bad("each instance has sopInstanceUid, bytes (base64) and declaredSha256");
    const imp = await db.tenant(orgId, async (c) => { await requireFeature(c, orgId, FLAG_OUTSIDE); return (await c.query("select * from outside_studies where org_id=$1 and id=$2", [orgId, importId])).rows[0]; });
    if (!imp || (owner && (imp.uploaded_by_kind !== owner.kind || imp.started_by !== owner.by)) || (!owner && EXTERNAL.includes(imp.source))) throw new DomainError("NOT_FOUND", "import");
    if (imp.state !== "IMPORTING") throw new DomainError("INVALID_TRANSITION", `the import is ${imp.state}`);
    const pacs = await pacsOf(orgId); let stored = 0, duplicate = 0;
    for (const x of list) {
      if (owner) await checkExternal(orgId, importId, imp.study_instance_uid, x.sopInstanceUid as string, Buffer.from(x.bytes as string, "base64"));
      const r = await ingestInstance(pacs, Buffer.from(x.bytes as string, "base64"), { sopInstanceUid: x.sopInstanceUid as string, seriesInstanceUid: i.seriesInstanceUid, studyInstanceUid: imp.study_instance_uid, accessionNumber: imp.accession }, x.declaredSha256 as string);
      if (r.duplicate) duplicate++; else stored++;
    }
    return db.tenant(orgId, async (c) => {
      const u = (await c.query("update outside_studies set instance_count=instance_count+$3, duplicate_count=duplicate_count+$4 where org_id=$1 and id=$2 returning instance_count", [orgId, importId, stored, duplicate])).rows[0];
      return { importId, stored, duplicate, total: u.instance_count as number };
    });
  }
  async function finishOutsideImport(p: Principal, importId: string, i: { abandon?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.register");
    const abandon = i.abandon === true;
    if (abandon && (typeof i.reason !== "string" || i.reason.trim().length < 3)) throw new DomainError("REASON_REQUIRED", "abandoning an import needs a reason");
    return db.tenant(p.orgId, async (c) => {
      const r = (await c.query("select * from outside_studies where org_id=$1 and id=$2 for update", [p.orgId, importId])).rows[0]; if (!r || EXTERNAL.includes(r.source)) throw new DomainError("NOT_FOUND", "import");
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
  /** Type check and malware scan of one uploaded instance: readable DICOM Part 10 of a storage class, from the declared study, with the SOP UID it claims, at
   *  most 50 MB, verified clean by the scanner (radiology.upload_scan; without a scanner external uploads are refused, fail closed). */
  async function checkExternal(orgId: string, importId: string, studyUid: string, sopUid: string, bytes: Buffer) {
    if (bytes.length > MAX_UPLOAD_BYTES) throw new DomainError("UPLOAD_SIZE", "an image is at most 50 MB");
    let ds; try { ds = decodePart10(bytes).data; } catch { throw new DomainError("UPLOAD_TYPE_REJECTED", "not a readable DICOM file"); }
    const cls = str(ds, tag(0x0008, 0x0016)) ?? ""; if (!cls.startsWith(STORAGE_PREFIX)) throw new DomainError("UPLOAD_TYPE_REJECTED", "not a DICOM image or report object");
    if (str(ds, tag(0x0020, 0x000d)) !== studyUid || str(ds, tag(0x0008, 0x0018)) !== sopUid) throw new DomainError("UPLOAD_TYPE_REJECTED", "the file is not from the declared study");
    const scan = await d.providerWiring?.scanUpload(orgId, importId, `outside-${importId}`, bytes);
    if (!scan?.scanned) throw new DomainError("SCANNER_REQUIRED", "uploads from outside the centre need the malware scanner (radiology.upload_scan)");
  }
  async function finishExternal(orgId: string, importId: string, owner: { kind: "PATIENT" | "REFERRER"; by: string }) {
    return db.tenant(orgId, async (c) => {
      const r = (await c.query("select * from outside_studies where org_id=$1 and id=$2 for update", [orgId, importId])).rows[0];
      if (!r || r.uploaded_by_kind !== owner.kind || r.started_by !== owner.by) throw new DomainError("NOT_FOUND", "import");
      if (r.state !== "IMPORTING") throw new DomainError("INVALID_TRANSITION", `the upload is ${r.state}`);
      if (r.instance_count < 1) throw new DomainError("NO_INSTANCES", "nothing was uploaded yet");
      const u = (await c.query("update outside_studies set state='PENDING_REVIEW', completed_at=$3 where org_id=$1 and id=$2 returning *", [orgId, importId, d.now()])).rows[0];
      await audit(c, orgId, owner.by, "OUTSIDE_UPLOAD_SUBMITTED", "patient", r.patient_key, { importId, instances: r.instance_count, kind: owner.kind });
      return view(u);
    });
  }
  // ---- patient app
  const patientOwner = (p: Principal) => { requireRole(p, "PATIENT"); if (!p.patientKey) throw new DomainError("FORBIDDEN", "no patient identity"); return { kind: "PATIENT" as const, by: p.userId }; };
  async function patientStartUpload(p: Principal, i: StartIn) {
    const o = patientOwner(p);
    return startCore(p.orgId, o.by, "PATIENT", { ...i, patientKey: p.patientKey, source: "PATIENT_UPLOAD", identityMethod: "PATIENT_SIGNED_IN", consentRef: `patient-upload:${p.userId}:${d.now()}` });
  }
  const patientAddUpload = (p: Principal, id: string, i: { seriesInstanceUid?: unknown; instances?: unknown }) => addCore(p.orgId, id, i, patientOwner(p));
  const patientFinishUpload = (p: Principal, id: string) => finishExternal(p.orgId, id, patientOwner(p));
  // ---- referrer (signed in through Passport, S21): for a referral that names them and still has an active, consented link
  async function referrerOwner(p: Principal, referralId: string) {
    requireRole(p, "REFERRER"); if (!p.referrerRef) throw new DomainError("FORBIDDEN", "no referrer identity");
    return db.tenant(p.orgId, async (c) => {
      const l = (await c.query("select consent_ref from referrer_links where org_id=$1 and referral_id=$2 and referrer_ref=$3 and revoked_at is null and expires_at > $4 order by expires_at desc limit 1", [p.orgId, referralId, p.referrerRef, d.now()])).rows[0];
      const ref = (await c.query("select record from referrals where id=$1 and claimed_org_id=$2", [referralId, p.orgId])).rows[0];
      if (!l || !ref) throw new DomainError("NOT_FOUND", "referral");
      return { owner: { kind: "REFERRER" as const, by: p.userId }, patientKey: ref.record.document.patientKey as string, consentRef: l.consent_ref as string };
    });
  }
  async function referrerStartUpload(p: Principal, referralId: string, i: StartIn) {
    const r = await referrerOwner(p, referralId);
    return startCore(p.orgId, r.owner.by, "REFERRER", { ...i, patientKey: r.patientKey, source: "REFERRER_UPLOAD", identityMethod: "REFERRER_PASSPORT", consentRef: r.consentRef });
  }
  const referrerAddUpload = (p: Principal, id: string, i: { seriesInstanceUid?: unknown; instances?: unknown }) => { requireRole(p, "REFERRER"); return addCore(p.orgId, id, i, { kind: "REFERRER", by: p.userId }); };
  const referrerFinishUpload = (p: Principal, id: string) => { requireRole(p, "REFERRER"); return finishExternal(p.orgId, id, { kind: "REFERRER", by: p.userId }); };
  // ---- reception review: the upload becomes part of the patient's record (IMPORTED) or is rejected with a reason
  async function pendingUploads(p: Principal) {
    requirePermission(p, "radiology.register");
    return db.tenant(p.orgId, async (c) => ({ uploads: (await c.query("select * from outside_studies where org_id=$1 and state='PENDING_REVIEW' order by completed_at", [p.orgId])).rows.map(view) }));
  }
  async function reviewUpload(p: Principal, id: string, i: { decision?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.register");
    if (i.decision !== "ACCEPT" && i.decision !== "REJECT") throw bad("decision is ACCEPT or REJECT");
    if (i.decision === "REJECT" && (typeof i.reason !== "string" || i.reason.trim().length < 3)) throw new DomainError("REASON_REQUIRED", "a rejection needs a reason");
    return db.tenant(p.orgId, async (c) => {
      const u = (await c.query("update outside_studies set state=$3, reviewed_by=$4, review_note=$5, reviewed_at=$6 where org_id=$1 and id=$2 and state='PENDING_REVIEW' returning *", [p.orgId, id, i.decision === "ACCEPT" ? "IMPORTED" : "REJECTED", p.userId, typeof i.reason === "string" ? i.reason.trim().slice(0, 300) : null, d.now()])).rows[0];
      if (!u) throw new DomainError("NOT_FOUND", "upload waiting for review");
      // a rejected upload stays in the archive under its outside accession, linked to nobody; removing it from the PACS is an archive operation (not exposed here)
      await audit(c, p.orgId, p.userId, i.decision === "ACCEPT" ? "OUTSIDE_UPLOAD_ACCEPTED" : "OUTSIDE_UPLOAD_REJECTED", "patient", u.patient_key, { importId: id });
      return view(u);
    });
  }
  return { startOutsideImport, addOutsideInstances, finishOutsideImport, patientOutsideStudies, patientStartUpload, patientAddUpload, patientFinishUpload, referrerStartUpload, referrerAddUpload, referrerFinishUpload, pendingUploads, reviewUpload };
}
