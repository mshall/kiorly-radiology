import { DomainError } from "@kiorly/vertical-framework";
import { ATTACHMENT_KINDS, CONSENT_KINDS, STARTER_CONSENT_TEMPLATES, advanceAligner, approveTemplate, cancelRx, checkAttachment, checkTeeth, consentSupports, draftNote, draftRx, editNote, implantEvent, issueRx, openOrthoCase, orthoEvent,
  placeImplant, planImplant, safeFilename, signConsent, signNote, validateEndo, validatePediatricVisit, validateSurgery, verifyNoteSeal, withdrawConsent, RX_NOTICE, ageYearsAt, isMinor, rxControlledBlockers } from "@kiorly/dental-domain";
import type { ClinicalNote, ConsentRecord, ConsentTemplate, DentalExam, EndoRecord, ImplantEvent, ImplantFixture, ImplantSite, NoteKind, OrthoCase, OrthoEvent, PediatricVisit, Prescription, RxItem, SurgeryRecord } from "@kiorly/dental-domain";
import { isControlled } from "@kiorex/erx-core"; // E16 shared rule, injected into the domain as a port
import { emit } from "./outbox.ts";
import { requireCredential } from "./charts.ts";
import { arr, bad, checkRev, ident, notFound, obj, oneOf, patientDob, row, str } from "./core.ts";
import type { Ctx, Deps, Op, Rec } from "./core.ts";

const ok = (x: Ctx, suffix = "") => ({ key: `${x.key}${suffix}`, actor: x.p.userId, at: x.now });
const noteView = (r: Rec) => ({ id: r.id, rev: r.rv, note: r.note as ClinicalNote, sealValid: (r.note as ClinicalNote).status === "SIGNED" ? verifyNoteSeal(r.note) : null });
const tplView = (r: Rec) => ({ id: r.id, rev: r.rv, template: r.template as ConsentTemplate });
const csView = (r: Rec) => ({ id: r.id, consent: r.consent as ConsentRecord, withdrawn: r.withdrawn });
const rxView = (r: Rec) => ({ id: r.id, rev: r.rv, prescription: r.rx as Prescription, notice: RX_NOTICE });
const atView = (r: Rec) => ({ id: r.id, patientRef: r.patient_ref, kind: r.kind, filename: r.filename, mime: r.mime, sizeBytes: r.size_bytes, sha256: r.sha256, teeth: r.teeth, appointmentId: r.appointment_id, examId: r.exam_id, studyUid: r.study_uid, caption: r.caption, createdBy: r.created_by, createdAt: (r.created_at as Date).toISOString(), archived: !!r.archived_at });
const CLIN = ["dental.chart", "dental.treat", "dental.plan"];

export function recordsApi(d: Deps, op: Op, scanUpload: (orgId: string, subjectId: string, filename: string, bytes: Uint8Array) => Promise<{ scanned: boolean }> = async () => ({ scanned: false })) {
  // ------------------------------------------------------------------ clinical notes
  const noteDraft = op({ name: "draft-note", perm: CLIN, write: true, entity: "note" }, async (x, i: Rec) => {
    const id = ident(i.noteId, "noteId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    if (i.addendumOf) { const base = await row(x.c, "notes", x.orgId, ident(i.addendumOf, "addendumOf")); if (base.status !== "SIGNED") throw bad("an addendum is written against a signed note"); }
    const n = draftNote({ id, patientRef, kind: oneOf(i.kind ?? (i.addendumOf ? "ADDENDUM" : "SOAP"), "kind", ["SOAP", "PROGRESS", "POST_OP", "ADDENDUM"] as readonly NoteKind[]), body: obj(i.body, "body"), author: x.p.userId, at: x.now, teeth: checkTeeth(i.teeth ?? []),
      ...(i.appointmentId ? { appointmentId: ident(i.appointmentId, "appointmentId") } : {}), ...(i.addendumOf ? { addendumOf: ident(i.addendumOf, "addendumOf") } : {}) });
    await x.c.query("insert into notes(org_id,id,patient_ref,status,note) values($1,$2,$3,$4,$5)", [x.orgId, id, patientRef, n.status, JSON.stringify(n)]);
    return noteView(await row(x.c, "notes", x.orgId, id));
  });
  const noteEdit = op({ name: "edit-note", perm: CLIN, write: true, entity: "note" }, async (x, i: Rec) => {
    const id = ident(i.noteId, "noteId"); const r = await row(x.c, "notes", x.orgId, id, true); checkRev(r, i.expectedRev);
    const n = editNote(r.note, obj(i.body, "body"), i.teeth ? checkTeeth(i.teeth) : undefined, x.p.userId);
    await x.c.query("update notes set note=$3, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(n)]);
    return noteView(await row(x.c, "notes", x.orgId, id));
  });
  const noteSign = op({ name: "sign-note", perm: ["dental.sign"], write: true, entity: "note" }, async (x, i: Rec) => {
    requireCredential(x);
    const id = ident(i.noteId, "noteId"); const r = await row(x.c, "notes", x.orgId, id, true); checkRev(r, i.expectedRev);
    const n = signNote(r.note, x.p.userId, x.now);
    await x.c.query("update notes set note=$3, status='SIGNED', rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(n)]);
    return noteView(await row(x.c, "notes", x.orgId, id));
  });
  const noteList = op({ name: "list-notes", perm: ["dental.view"], audit: true, entity: "note" }, async (x, i: { patientRef: string }) => ({ notes: (await x.c.query("select * from notes where org_id=$1 and patient_ref=$2 order by created_at desc limit 200", [x.orgId, i.patientRef])).rows.map((r) => noteView(r as Rec)) }));

  // ------------------------------------------------------------------ consent forms and signed consents
  const tplCreate = op({ name: "create-consent-template", perm: ["dental.consent.manage", "dental.admin"], write: true, entity: "consent-template" }, async (x, i: Rec) => {
    const id = ident(i.templateId, "templateId"); const kind = oneOf(i.kind, "kind", CONSENT_KINDS);
    const ver = ((await x.c.query("select coalesce(max(version),0)::int v from consent_templates where org_id=$1 and kind=$2", [x.orgId, kind])).rows[0].v as number) + 1;
    const t: ConsentTemplate = { id, kind, version: ver, titleEn: str(i.titleEn, "titleEn", 160), titleAr: str(i.titleAr, "titleAr", 160), bodyEn: str(i.bodyEn, "bodyEn", 20000), bodyAr: str(i.bodyAr, "bodyAr", 20000), status: "DRAFT" };
    await x.c.query("insert into consent_templates(org_id,id,kind,version,status,template) values($1,$2,$3,$4,$5,$6)", [x.orgId, id, kind, ver, "DRAFT", JSON.stringify(t)]);
    return tplView(await row(x.c, "consent_templates", x.orgId, id));
  });
  const tplSeed = op({ name: "seed-starter-consent-templates", perm: ["dental.consent.manage", "dental.admin"], write: true, admin: true, entity: "consent-template" }, async (x) => {
    let n = 0;
    for (const s of STARTER_CONSENT_TEMPLATES) {
      if ((await x.c.query("select 1 from consent_templates where org_id=$1 and kind=$2", [x.orgId, s.kind])).rowCount) continue;
      const id = `tpl-${s.kind.toLowerCase()}-1`; const t: ConsentTemplate = { ...s, id, version: 1, status: "DRAFT" };
      await x.c.query("insert into consent_templates(org_id,id,kind,version,status,template) values($1,$2,$3,1,'DRAFT',$4)", [x.orgId, id, s.kind, JSON.stringify(t)]); n++;
    }
    return { id: "starter-templates", created: n };
  });
  const tplEdit = op({ name: "edit-consent-template", perm: ["dental.consent.manage", "dental.admin"], write: true, entity: "consent-template" }, async (x, i: Rec) => {
    const id = ident(i.templateId, "templateId"); const r = await row(x.c, "consent_templates", x.orgId, id, true); checkRev(r, i.expectedRev);
    if (r.status !== "DRAFT") throw new DomainError("SIGNED_IMMUTABLE", "an approved form is replaced by a new version, never edited");
    const t = { ...(r.template as ConsentTemplate), titleEn: str(i.titleEn, "titleEn", 160), titleAr: str(i.titleAr, "titleAr", 160), bodyEn: str(i.bodyEn, "bodyEn", 20000), bodyAr: str(i.bodyAr, "bodyAr", 20000) };
    await x.c.query("update consent_templates set template=$3, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(t)]);
    return tplView(await row(x.c, "consent_templates", x.orgId, id));
  });
  const tplApprove = op({ name: "approve-consent-template", perm: ["dental.consent.manage"], write: true, entity: "consent-template" }, async (x, i: Rec) => {
    const id = ident(i.templateId, "templateId"); const r = await row(x.c, "consent_templates", x.orgId, id, true); checkRev(r, i.expectedRev);
    const t = approveTemplate(r.template, x.p.userId, str(i.legalReviewRef, "legalReviewRef", 120), x.now);
    // a newly approved version retires the previous approved version of the same kind (signed consents keep pointing at the version they signed)
    await x.c.query("update consent_templates set status='RETIRED', template=jsonb_set(template,'{status}','\"RETIRED\"'), rv=rv+1 where org_id=$1 and kind=$2 and status='APPROVED' and id<>$3", [x.orgId, t.kind, id]);
    await x.c.query("update consent_templates set template=$3, status='APPROVED', rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(t)]);
    return tplView(await row(x.c, "consent_templates", x.orgId, id));
  });
  const tplList = op({ name: "list-consent-templates", perm: ["dental.view"] }, async (x) => ({ templates: (await x.c.query("select * from consent_templates where org_id=$1 order by kind, version desc", [x.orgId])).rows.map((r) => tplView(r as Rec)) }));
  const csSign = op({ name: "sign-consent", perm: ["dental.front_desk", "dental.treat", "dental.plan"], write: true, entity: "consent" }, async (x, i: Rec) => {
    const id = ident(i.consentId, "consentId"); const patientRef = ident(i.patientRef, "patientRef"); const dob = await patientDob(x.c, x.orgId, patientRef);
    const t = (await row(x.c, "consent_templates", x.orgId, ident(i.templateId, "templateId"))).template as ConsentTemplate;
    const c = signConsent(t, { id, patientRef, patientIsMinor: ageYearsAt(dob, x.now) < (await x.cfg()).minorAgeYears, by: oneOf(i.by, "by", ["PATIENT", "GUARDIAN"]), signerName: str(i.signerName, "signerName", 120), ...(i.guardianRef ? { guardianRef: ident(i.guardianRef, "guardianRef") } : {}),
      method: oneOf(i.method ?? "TYPED", "method", ["TYPED", "DRAWN"]), signature: str(i.signature, "signature", 200_000), locale: i.locale === "en" ? "en" : "ar", ...(i.witness ? { witness: str(i.witness, "witness", 120) } : {}), at: x.now,
      ...(i.planId ? { planId: ident(i.planId, "planId") } : {}), ...(i.itemId ? { itemId: ident(i.itemId, "itemId") } : {}), teeth: checkTeeth(i.teeth ?? []) });
    await x.c.query("insert into consents(org_id,id,patient_ref,template_id,kind,consent) values($1,$2,$3,$4,$5,$6)", [x.orgId, id, patientRef, t.id, t.kind, JSON.stringify(c)]);
    await emit(x.c, x.orgId, "DentalConsentSigned", { consentId: id, patientRef, kind: t.kind, templateVersion: t.version, at: x.now }, `DentalConsentSigned:${id}`, x.now);
    return csView(await row(x.c, "consents", x.orgId, id));
  });
  const csWithdraw = op({ name: "withdraw-consent", perm: ["dental.front_desk", "dental.treat", "dental.plan"], write: true, entity: "consent" }, async (x, i: Rec) => {
    const id = ident(i.consentId, "consentId"); const r = await row(x.c, "consents" as never, x.orgId, id, true);
    const c = withdrawConsent(r.consent, str(i.reason, "reason", 300), x.now);
    await x.c.query("update consents set consent=$3, withdrawn=true where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(c)]);
    return csView(await row(x.c, "consents" as never, x.orgId, id));
  });
  const csList = op({ name: "list-consents", perm: ["dental.view"], audit: true, entity: "consent" }, async (x, i: { patientRef: string }) => ({ consents: (await x.c.query("select * from consents where org_id=$1 and patient_ref=$2 order by created_at desc", [x.orgId, i.patientRef])).rows.map((r) => csView(r as Rec)) }));

  // ------------------------------------------------------------------ prescription records (print only; hand-off to Clinic eRx behind dental.erx_handoff)
  const rxDraft = op({ name: "draft-prescription", perm: ["dental.prescribe"], write: true, entity: "prescription" }, async (x, i: Rec) => {
    requireCredential(x);
    const id = ident(i.prescriptionId, "prescriptionId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    const r = draftRx({ id, patientRef, prescriberId: x.p.userId, items: arr<RxItem>(i.items, "items"), indication: str(i.indication, "indication", 300), at: x.now }, { controlledIngredients: (await x.cfg()).controlledIngredients, isControlled });
    await x.c.query("insert into prescriptions(org_id,id,patient_ref,status,rx) values($1,$2,$3,$4,$5)", [x.orgId, id, patientRef, r.status, JSON.stringify(r)]);
    return rxView(await row(x.c, "prescriptions", x.orgId, id));
  });
  const rxIssue = op({ name: "issue-prescription", perm: ["dental.prescribe"], write: true, entity: "prescription" }, async (x, i: Rec) => {
    requireCredential(x);
    const id = ident(i.prescriptionId, "prescriptionId"); const r = await row(x.c, "prescriptions", x.orgId, id, true); checkRev(r, i.expectedRev);
    if (r.rx.prescriberId !== x.p.userId) throw new DomainError("FORBIDDEN", "only the prescriber issues their prescription");
    const n = issueRx(r.rx, i.allergiesChecked === true, x.now, { controlledIngredients: (await x.cfg()).controlledIngredients, isControlled });
    await x.c.query("update prescriptions set rx=$3, status=$4, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(n), n.status]);
    await emit(x.c, x.orgId, "DentalPrescriptionIssued", { prescriptionId: id, patientRef: n.patientRef, at: x.now }, `DentalPrescriptionIssued:${id}`, x.now);
    return rxView(await row(x.c, "prescriptions", x.orgId, id));
  });
  const rxCancel = op({ name: "cancel-prescription", perm: ["dental.prescribe"], write: true, entity: "prescription" }, async (x, i: Rec) => {
    const id = ident(i.prescriptionId, "prescriptionId"); const r = await row(x.c, "prescriptions", x.orgId, id, true); checkRev(r, i.expectedRev);
    const n = cancelRx(r.rx, str(i.reason, "reason", 300), x.now);
    await x.c.query("update prescriptions set rx=$3, status=$4, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(n), n.status]);
    return rxView(await row(x.c, "prescriptions", x.orgId, id));
  });
  /** Starts a prescription in Kiorly Clinic eRx for the prescriber to complete and sign there. Needs the flag and a configured port; failure leaves the record untouched. */
  const rxHandoff = op({ name: "handoff-prescription", perm: ["dental.prescribe"], write: true, flag: "dental.erx_handoff", entity: "prescription" }, async (x, i: Rec) => {
    requireCredential(x);
    if (!d.prescriptions) throw new DomainError("INTEGRATION_NOT_CONFIGURED", "the Clinic eRx endpoint is not configured for this deployment");
    const id = ident(i.prescriptionId, "prescriptionId"); const r = await row(x.c, "prescriptions", x.orgId, id, true);
    if (r.rx.status !== "ISSUED") throw new DomainError("INVALID_TRANSITION", "hand off an issued record");
    if (rxControlledBlockers(r.rx.items, (await x.cfg()).controlledIngredients, isControlled).length) throw new DomainError("CONTROLLED_NOT_PERMITTED", "controlled medicines are never handed to eRx"); // E16: never relayed, even for a record issued before the list grew
    const out = await d.prescriptions.startPrescription({ encounterRef: id, patientRef: r.rx.patientRef, prescriberId: x.p.userId });
    const n = { ...r.rx, erxDraftRef: out.draftRef };
    await x.c.query("update prescriptions set rx=$3, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(n)]);
    return rxView(await row(x.c, "prescriptions", x.orgId, id));
  });
  const rxList = op({ name: "list-prescriptions", perm: ["dental.view"], audit: true, entity: "prescription" }, async (x, i: { patientRef: string }) => ({ prescriptions: (await x.c.query("select * from prescriptions where org_id=$1 and patient_ref=$2 order by created_at desc", [x.orgId, i.patientRef])).rows.map((r) => rxView(r as Rec)) }));

  // ------------------------------------------------------------------ attachments (files live in the database behind this interface; an object-store adapter replaces it without changing the API)
  const atUpload = op({ name: "upload-attachment", perm: [...CLIN, "dental.assist", "dental.front_desk"], write: true, entity: "attachment" }, async (x, i: Rec) => {
    const id = ident(i.attachmentId, "attachmentId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    const kind = oneOf(i.kind, "kind", ATTACHMENT_KINDS); const b64 = str(i.dataBase64, "dataBase64", 9_000_000);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw bad("dataBase64 is not valid base64");
    const data = Buffer.from(b64, "base64"); const chk = checkAttachment(kind, typeof i.mime === "string" ? i.mime : "", data);
    await scanUpload(x.orgId, id, String(i.filename ?? "upload"), data); // E47: with dental.upload_scan ON only a verified-clean file is stored (fail closed); OFF = unchanged
    if (i.studyUid && !(await x.c.query("select 1 from imaging_studies where org_id=$1 and study_uid=$2 and patient_ref=$3", [x.orgId, String(i.studyUid), patientRef])).rowCount) throw bad("the study is not linked to this patient");
    await x.c.query("insert into attachments(org_id,id,patient_ref,kind,filename,mime,size_bytes,sha256,teeth,appointment_id,exam_id,study_uid,caption,data,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)",
      [x.orgId, id, patientRef, kind, safeFilename(str(i.filename, "filename", 150)), chk.mime, data.length, chk.sha256, JSON.stringify(checkTeeth(i.teeth ?? [])), i.appointmentId ? ident(i.appointmentId, "appointmentId") : null, i.examId ? ident(i.examId, "examId") : null, i.studyUid ? String(i.studyUid) : null, i.caption ? str(i.caption, "caption", 200) : null, data, x.p.userId]);
    return atView(await row(x.c, "attachments" as never, x.orgId, id));
  });
  const atList = op({ name: "list-attachments", perm: ["dental.view"] }, async (x, i: { patientRef: string; tooth?: number }) => ({
    attachments: (await x.c.query("select id,patient_ref,kind,filename,mime,size_bytes,sha256,teeth,appointment_id,exam_id,study_uid,caption,created_by,created_at,archived_at from attachments where org_id=$1 and patient_ref=$2 and archived_at is null and ($3::int is null or teeth @> to_jsonb($3::int)) order by created_at desc limit 300", [x.orgId, i.patientRef, i.tooth ?? null])).rows.map((r) => atView(r as Rec)) }));
  const atGet = op({ name: "get-attachment", perm: ["dental.view"], audit: true, entity: "attachment" }, async (x, i: { attachmentId: string }) => {
    const r = await row(x.c, "attachments" as never, x.orgId, i.attachmentId); return { ...atView(r), data: r.data as Buffer };
  });
  const atArchive = op({ name: "archive-attachment", perm: [...CLIN, "dental.admin"], write: true, entity: "attachment" }, async (x, i: Rec) => {
    const r = await x.c.query("update attachments set archived_at=$3, archive_reason=$4 where org_id=$1 and id=$2 and archived_at is null returning id", [x.orgId, ident(i.attachmentId, "attachmentId"), x.now, str(i.reason, "reason", 200)]);
    if (!r.rowCount) throw notFound("attachment"); return { id: r.rows[0].id, archived: true };
  });

  // ------------------------------------------------------------------ specialty records (entitlement dental.specialties)
  const SP = { perm: ["dental.treat"], write: true as const, entitlement: "dental.specialties", entity: "specialty-record" };
  const spSave = async (x: Ctx, id: string, patientRef: string, kind: string, state: string | null, data: unknown) => {
    await x.c.query("insert into specialty_records(org_id,id,patient_ref,kind,state,data) values($1,$2,$3,$4,$5,$6)", [x.orgId, id, patientRef, kind, state, JSON.stringify(data)]);
  };
  const spUpdate = async (x: Ctx, id: string, state: string | null, data: unknown) => { await x.c.query("update specialty_records set data=$3, state=$4, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(data), state]); };
  const spView = (r: Rec) => ({ id: r.id, rev: r.rv, kind: r.kind, patientRef: r.patient_ref, state: r.state, data: r.data });
  const spGet = async (x: Ctx, id: string, kind: string, lock = false) => { const r = await row(x.c, "specialty_records" as never, x.orgId, id, lock); if (r.kind !== kind) throw notFound(`${kind} record ${id}`); return r; };
  const latestExam = async (x: Ctx, patientRef: string): Promise<DentalExam | undefined> => {
    const e = (await x.c.query("select * from exams where org_id=$1 and patient_ref=$2 and status='SIGNED' order by version desc limit 1", [x.orgId, patientRef])).rows[0] as Rec | undefined;
    return e ? { dentition: e.dentition, snapshot: { chartId: e.chart_id, kind: e.meta.kind, subjectRef: e.patient_ref, version: e.version, supersedesVersion: e.meta.supersedesVersion, amendReason: e.meta.amendReason, status: e.status, recordedBy: e.meta.recordedBy, takenAt: e.meta.takenAt, findings: e.findings, signedBy: e.meta.signedBy, signedAt: e.meta.signedAt, sealSha256: e.seal } } : undefined;
  };
  const endo = op({ name: "record-endodontics", ...SP }, async (x, i: Rec) => {
    const id = ident(i.recordId, "recordId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    const rec = { tooth: Number(i.tooth), canals: arr(i.canals, "canals"), ...(i.obturation ? { obturation: obj(i.obturation, "obturation") } : {}), by: x.p.userId } as EndoRecord;
    const issues = validateEndo(rec); if (issues.length) throw new DomainError("ENDO_INVALID", issues.join("; "));
    await spSave(x, id, patientRef, "ENDO", null, rec); return spView(await spGet(x, id, "ENDO"));
  });
  const implantPlan = op({ name: "plan-implant", ...SP }, async (x, i: Rec) => {
    const id = ident(i.recordId, "recordId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    const s = planImplant(id, patientRef, Number(i.tooth), await latestExam(x, patientRef)); await spSave(x, id, patientRef, "IMPLANT", s.stage.state, s); return spView(await spGet(x, id, "IMPLANT"));
  });
  const implantPlace = op({ name: "place-implant", ...SP }, async (x, i: Rec) => {
    const id = ident(i.recordId, "recordId"); const r = await spGet(x, id, "IMPLANT", true); checkRev(r, i.expectedRev);
    const f = obj(i.fixture, "fixture") as unknown as ImplantFixture; const s = placeImplant(r.data as ImplantSite, f, ok(x)); await spUpdate(x, id, s.stage.state, s); return spView(await spGet(x, id, "IMPLANT"));
  });
  const implantDo = op({ name: "implant-event", ...SP }, async (x, i: Rec) => {
    const id = ident(i.recordId, "recordId"); const r = await spGet(x, id, "IMPLANT", true); checkRev(r, i.expectedRev);
    const s = implantEvent(r.data as ImplantSite, oneOf(i.event, "event", ["heal", "uncover", "restore", "fail", "remove"] as readonly Exclude<ImplantEvent, "place">[]), { ...ok(x), ...(i.note ? { note: str(i.note, "note", 200) } : {}) });
    await spUpdate(x, id, s.stage.state, s); return spView(await spGet(x, id, "IMPLANT"));
  });
  const orthoOpen = op({ name: "open-ortho-case", ...SP }, async (x, i: Rec) => {
    const id = ident(i.recordId, "recordId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    const c = openOrthoCase(id, patientRef, oneOf(i.appliance, "appliance", ["FIXED", "ALIGNER", "REMOVABLE", "FUNCTIONAL"]), i.alignersTotal === undefined ? undefined : Number(i.alignersTotal));
    await spSave(x, id, patientRef, "ORTHO", c.state.state, c); return spView(await spGet(x, id, "ORTHO"));
  });
  const orthoDo = op({ name: "ortho-event", ...SP }, async (x, i: Rec) => {
    const id = ident(i.recordId, "recordId"); const r = await spGet(x, id, "ORTHO", true); checkRev(r, i.expectedRev);
    const e = String(i.event);
    const c = e === "advance_aligner" ? advanceAligner(r.data as OrthoCase) : orthoEvent(r.data as OrthoCase, oneOf(e, "event", ["records_done", "start_active", "debond", "close", "discontinue"] as readonly OrthoEvent[]), { ...ok(x), ...(i.note ? { note: str(i.note, "note", 200) } : {}) });
    await spUpdate(x, id, c.state.state, c); return spView(await spGet(x, id, "ORTHO"));
  });
  const pedi = op({ name: "record-pediatric-visit", ...SP }, async (x, i: Rec) => {
    const id = ident(i.recordId, "recordId"); const patientRef = ident(i.patientRef, "patientRef"); const dob = await patientDob(x.c, x.orgId, patientRef);
    const v = obj(i.visit, "visit") as unknown as PediatricVisit; const issues = validatePediatricVisit(v); if (issues.length) throw new DomainError("PEDIATRIC_INVALID", issues.join("; "));
    if (!isMinor(dob, x.now, (await x.cfg()).minorAgeYears)) throw bad("the patient is not a minor under the configured age");
    if (!v.guardianPresent || !v.guardianRef) throw new DomainError("GUARDIAN_REQUIRED", "a pediatric visit records the guardian who attended");
    await spSave(x, id, patientRef, "PEDIATRIC", null, v); return spView(await spGet(x, id, "PEDIATRIC"));
  });
  const surgery = op({ name: "record-surgery", ...SP }, async (x, i: Rec) => {
    const id = ident(i.recordId, "recordId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    const r = obj(i.surgery, "surgery") as unknown as SurgeryRecord; const issues = validateSurgery(r); if (issues.length) throw new DomainError("SURGERY_INVALID", issues.join("; "));
    const c = await x.c.query("select consent, withdrawn from consents where org_id=$1 and id=$2", [x.orgId, r.consentRef]);
    const sup = consentSupports(c.rowCount ? ((c.rows[0].consent as ConsentRecord)) : undefined, patientRef); if (!sup.ok) throw new DomainError("CONSENT_REQUIRED", sup.reason ?? "consent");
    await spSave(x, id, patientRef, "SURGERY", null, r); return spView(await spGet(x, id, "SURGERY"));
  });
  const spList = op({ name: "list-specialty-records", perm: ["dental.view"], entitlement: undefined }, async (x, i: { patientRef: string; kind?: string }) => ({ records: (await x.c.query("select * from specialty_records where org_id=$1 and patient_ref=$2 and ($3::text is null or kind=$3) order by created_at desc", [x.orgId, i.patientRef, i.kind ?? null])).rows.map((r) => spView(r as Rec)) }));
  return { noteDraft, noteEdit, noteSign, noteList, tplCreate, tplSeed, tplEdit, tplApprove, tplList, csSign, csWithdraw, csList, rxDraft, rxIssue, rxCancel, rxHandoff, rxList, atUpload, atList, atGet, atArchive, endo, implantPlan, implantPlace, implantDo, orthoOpen, orthoDo, pedi, surgery, spList };
}
