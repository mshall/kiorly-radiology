import { protocolBlocker } from "./protocols.ts";
import { useRefundApproval } from "./accounting.ts";
import { featureOn, flagOn, requireFeature } from "./pacs-integration.ts";
import { credentialStanding } from "./credentials.ts";
import { consumeHold, sweepHolds } from "./holds.ts";
import { decodePart10, str, tag, isDicomUid } from "@kiorly/radiology-adapters";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { checkStructured, followupFor, contrastSafety,
  DomainError, MODALITIES, applyEvent, bookingMachine, examMachine, paymentMachine, checkSlot, canStartExamination, canReleaseReport,
  issueReferral, receiveExternalPaperReferral, confirmExternalManually, claimReferral, cancelReferral, amendReferral, recordFulfilment, verifyReference, sha256,
  evaluateScreening, recordScreeningDecision, selfBookingAllowed, nextAccession, ingestInstance, reconcileStudy, integrity,
  createReport, saveDraft, submitForReview, confirmAiReviewed, signReport, releaseReport, verifySeal, startRevision, applySignedRevision,
  raiseCriticalFinding, acknowledgeCritical, escalationDue, newTracked,
  REQUIRED_QUESTIONS, checkKeyImages, checkRoomSlot } from "@kiorly/radiology-domain";
import { postLedger } from "@kiorly/vertical-framework";
import type { FollowupRule, ContrastFacts, ContrastPolicy, RoomBooking, ReferralDocument, ReferralRecord, ReportVersion, ReportContent, CriticalFinding, Channel, ScreeningRule, Equipment, Answer, Signer, ModalityId } from "@kiorly/radiology-domain";
import { audit, transitionRow } from "./db.ts";
import type { Tx } from "./db.ts";
import { emit } from "./outbox.ts";
import { requirePermission, requireRole } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { getConfig, setupApi } from "./setup.ts";
import type { Deps } from "./deps.ts";
import { captureCharge } from "./ris.ts";
import { screeningRulesFor } from "./safety-rules.ts";
import { referralWithdrawn } from "./inbox.ts";

type Row = Record<string, any>;
const nf = (x: unknown, what: string) => { if (!x) throw new DomainError("NOT_FOUND", what); return x as Row; };
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d));

export function clinicalApi(d: Deps) {
  const { db } = d;
  /** The tenant's own PACS when its DICOMweb integration is enabled, otherwise the deployment default. */
  const pacsOf = (orgId: string) => (d.pacsFor ? d.pacsFor(orgId) : Promise.resolve(d.pacs));
  const setup = setupApi(d);

  // ================= Referrals =================
  async function saveReferral(c: Tx, r: ReferralRecord, issuerOrg: string, claimedOrg: string | null, fresh = false) {
    const cols = [r.document.referralId, issuerOrg, claimedOrg, r.referenceHash, r.document.version, r.trust, r.status.state, r.status.version, JSON.stringify(r.status.appliedKeys), JSON.stringify(r.status.history), JSON.stringify(r)];
    if (fresh) await c.query("insert into referrals(id,issuer_org_id,claimed_org_id,reference_hash,version,trust,state,state_version,applied_keys,history,record) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", cols);
    else await c.query("update referrals set issuer_org_id=$2, claimed_org_id=$3, reference_hash=$4, version=$5, trust=$6, state=$7, state_version=$8, applied_keys=$9, history=$10, record=$11 where id=$1", cols);
  }
  const loadReferral = async (c: Tx, id: string, lock = false): Promise<{ rec: ReferralRecord; issuer: string; claimed: string | null }> => {
    const r = nf((await c.query(`select * from referrals where id=$1${lock ? " for update" : ""}`, [id])).rows[0], "referral");
    return { rec: r.record as ReferralRecord, issuer: r.issuer_org_id, claimed: r.claimed_org_id };
  };

  /** Issuer identity and credential come from the authenticated principal, never from the request body. */
  async function issueDigitalReferral(p: Principal, i: { referralId: string; patientKey: string; source: ReferralDocument["source"]; items: { itemId: string; modality: string; procedureCode: string; bodyRegion: string; laterality?: "LEFT" | "RIGHT" | "BILATERAL" }[]; clinicalIndication: string; priority: ReferralDocument["priority"]; expiresAt: string }) {
    requirePermission(p, "radiology.referral.issue");
    const now = d.now();
    const doc: ReferralDocument = {
      referralId: i.referralId, version: 1, patientKey: i.patientKey, source: i.source, clinicalIndication: i.clinicalIndication, priority: i.priority, createdAt: now, expiresAt: i.expiresAt,
      referrer: { practitionerId: p.userId, organizationId: p.orgId, credentialStatus: p.credentialStatus ?? "UNVERIFIED" },
      items: i.items.map((x) => ({ ...x, fulfilledByExamIds: [] })),
    };
    for (const it of doc.items) if (!(it.modality in MODALITIES)) throw new DomainError("UNKNOWN_MODALITY", it.modality);
    const res = issueReferral(doc, d.attestor, p.userId, now);
    return db.tenant(p.orgId, async (c) => {
      await saveReferral(c, res.record, p.orgId, null, true);
      await audit(c, p.orgId, p.userId, "REFERRAL_ISSUED", "referral", i.referralId);
      await emit(c, p.orgId, "RadiologyReferralCreated", { referralId: i.referralId, source: i.source, patientKey: i.patientKey }, `RadiologyReferralCreated:${i.referralId}:1`, now);
      return { referralId: i.referralId, secureReference: res.secureReference };
    });
  }

  /** Public endpoint: only `valid` is ever returned and every failure is identical. */
  async function verifyPublic(reference: string): Promise<{ valid: boolean }> {
    const r = await db.system(async (c) => (await c.query("select record from referrals where reference_hash=$1", [sha256(reference ?? "")])).rows[0]);
    return verifyReference(r?.record as ReferralRecord | undefined, reference, d.attestor, d.now()).public;
  }

  async function claim(p: Principal, i: { reference: string; patientProof: unknown }) {
    requirePermission(p, "radiology.register");
    const now = d.now();
    const found = await db.system(async (c) => (await c.query("select id, record from referrals where reference_hash=$1", [sha256(i.reference ?? "")])).rows[0]);
    const failure = new DomainError("REFERRAL_NOT_VALID", "referral could not be verified");
    if (!found) throw failure;
    const proven = await d.patients.confirmIdentity((found.record as ReferralRecord).document.patientKey, i.patientProof);
    return db.system(async (c) => {
      const cur = await loadReferral(c, found.id, true);
      let out;
      try { out = claimReferral(cur.rec, i.reference, d.attestor, { organizationId: p.orgId, actor: p.userId }, proven, now); }
      catch (e) { if ((e as DomainError).code === "PATIENT_PROOF_REQUIRED" || (e as DomainError).code === "ALREADY_CLAIMED") throw e; throw failure; }
      await saveReferral(c, out.record, cur.issuer, p.orgId);
      await audit(c, p.orgId, p.userId, "REFERRAL_CLAIMED", "referral", found.id);
      await emit(c, p.orgId, "RadiologyReferralVerified", { referralId: found.id, trust: out.record.trust }, `RadiologyReferralVerified:${found.id}:${p.orgId}`, now);
      return { referralId: found.id as string, disclosure: out.disclosure };
    });
  }

  async function receivePaper(p: Principal, doc: Omit<ReferralDocument, "source" | "referrer" | "version" | "createdAt">) {
    requirePermission(p, "radiology.register");
    const now = d.now();
    const rec = receiveExternalPaperReferral({ ...doc, source: "EXTERNAL_PAPER", referrer: null, version: 1, createdAt: now, items: doc.items.map((x) => ({ ...x, fulfilledByExamIds: [] })) }, p.userId, now);
    return db.tenant(p.orgId, async (c) => { await saveReferral(c, rec, p.orgId, p.orgId, true); await audit(c, p.orgId, p.userId, "PAPER_REFERRAL_RECEIVED", "referral", doc.referralId); return { referralId: doc.referralId, trust: rec.trust }; });
  }
  async function confirmPaper(p: Principal, referralId: string, method: string) {
    requirePermission(p, "radiology.register");
    return db.tenant(p.orgId, async (c) => {
      const cur = await loadReferral(c, referralId, true);
      const rec = confirmExternalManually(cur.rec, p.userId, method, d.now());
      await saveReferral(c, rec, cur.issuer, cur.claimed); await audit(c, p.orgId, p.userId, "PAPER_REFERRAL_CONFIRMED_MANUALLY", "referral", referralId, { method }); return { trust: rec.trust };
    });
  }
  async function cancelDigitalReferral(p: Principal, referralId: string, reason: string) {
    requirePermission(p, "radiology.referral.issue");
    return db.tenant(p.orgId, async (c) => {
      const cur = await loadReferral(c, referralId, true);
      if (cur.issuer !== p.orgId || cur.rec.document.referrer?.practitionerId !== p.userId) throw new DomainError("FORBIDDEN", "only the issuing professional cancels");
      const rec = cancelReferral(cur.rec, p.userId, reason, d.now());
      await saveReferral(c, rec, cur.issuer, cur.claimed); await audit(c, p.orgId, p.userId, "REFERRAL_CANCELLED", "referral", referralId, { reason }); return { state: rec.status.state };
    });
  }
  async function amendDigitalReferral(p: Principal, referralId: string, changes: { clinicalIndication?: string; priority?: ReferralDocument["priority"] }, reason: string) {
    requirePermission(p, "radiology.referral.issue");
    return db.tenant(p.orgId, async (c) => {
      const cur = await loadReferral(c, referralId, true);
      if (cur.issuer !== p.orgId || cur.rec.document.referrer?.practitionerId !== p.userId) throw new DomainError("FORBIDDEN", "only the issuing professional amends");
      const { superseded, next } = amendReferral(cur.rec, changes, d.attestor, p.userId, reason, d.now());
      await saveReferral(c, superseded, cur.issuer, cur.claimed);
      const nid = `${referralId}~v${next.record.document.version}`;
      next.record.document.referralId = nid; // new version is its own row, linked by name
      const redone = issueReferral({ ...next.record.document, referralId: nid }, d.attestor, p.userId, d.now());
      await saveReferral(c, redone.record, cur.issuer, null, true);
      await audit(c, p.orgId, p.userId, "REFERRAL_AMENDED", "referral", referralId, { reason, next: nid });
      return { referralId: nid, secureReference: redone.secureReference };
    });
  }

  // ================= Bookings and equipment slots =================
  async function loadService(c: Tx, serviceId: string) { return nf((await c.query("select s.*, d.branch_id from services s join departments d on d.id=s.department_id where s.id=$1", [serviceId])).rows[0], "service"); }
  type RoomedEquipment = Equipment & { roomId: string | null };
  async function loadEquipment(c: Tx, id: string): Promise<RoomedEquipment> {
    const e = nf((await c.query("select * from equipment where id=$1", [id])).rows[0], "equipment");
    return { roomId: e.room_id ?? null, id: e.id, branchId: e.branch_id, modalities: e.modalities, status: e.status, maintenanceWindows: e.maintenance, requiredQualification: e.required_qualification, turnaroundMinutes: e.turnaround_minutes };
  }
  async function reserveSlot(c: Tx, orgId: string, eq: RoomedEquipment, bookingId: string, start: string, end: string) {
    // Serialise reservations of one machine. Without this, two overlapping requests each insert a tentative row, each waits for the other inside the exclusion
    // constraint check, and PostgreSQL aborts one with a deadlock (a 500 for the user). With it the loser simply finds the winner's row and is told the slot is taken.
    await c.query("select pg_advisory_xact_lock(hashtext($1))", [`equip:${orgId}:${eq.id}`]);
    await sweepHolds(c, orgId, d.now(), eq.id); // S01: a run-out hold stops blocking the machine before anyone books it
    const half = (eq.turnaroundMinutes * 60000) / 2;
    const lo = new Date(Date.parse(start) - half).toISOString(), hi = new Date(Date.parse(end) + half).toISOString();
    if (eq.roomId) {
      // §29: the room is occupied by whichever machine is in it. Serialise per room, then apply the domain rule against every active slot in that room.
      await c.query("select pg_advisory_xact_lock(hashtext($1))", [`room:${orgId}:${eq.roomId}`]);
      const rows = (await c.query("select booking_id, lower(during) s, upper(during) e from equipment_slots where active and room_id=$1 and during && tstzrange($2,$3,'[)')", [eq.roomId, lo, hi])).rows;
      const roomBookings: RoomBooking[] = rows.map((r) => ({ id: r.booking_id as string, roomId: eq.roomId!, start: new Date(r.s).toISOString(), end: new Date(r.e).toISOString(), active: true }));
      const blockers = checkRoomSlot({ id: eq.roomId, branchId: eq.branchId }, { start: lo, end: hi }, roomBookings, eq.branchId);
      if (blockers.length) throw new DomainError("ROOM_UNAVAILABLE", blockers.join(","));
    }
    await c.query("insert into equipment_slots(id,org_id,equipment_id,booking_id,during,room_id) values($1,$2,$3,$4,tstzrange($5,$6,'[)'),$7)", [randomUUID(), orgId, eq.id, bookingId, lo, hi, eq.roomId]);
  }
  const releaseSlot = (c: Tx, bookingId: string) => c.query("update equipment_slots set active=false where booking_id=$1", [bookingId]);

  async function createBooking(p: Principal, i: { bookingId?: string; serviceId: string; patientKey: string; equipmentId: string; start: string; end: string; referralId?: string; referralItemId?: string; channel?: "DIRECT" | "KIORLY"; holdId?: string }) {
    requirePermission(p, "radiology.register");
    const id = i.bookingId ?? randomUUID(); const now = d.now(); const channel = i.channel ?? "DIRECT";
    return db.tenant(p.orgId, async (c) => {
      const dup = (await c.query("select id from bookings where id=$1", [id])).rows[0]; if (dup) return { bookingId: id, replayed: true };
      const svc = await loadService(c, i.serviceId);
      requirePermission(p, "radiology.register", svc.department_id);
      const ctx = await setup.loadContext(c, p, { branchId: svc.branch_id, departmentId: svc.department_id, serviceId: svc.id });
      const { resolveOperatingMode, marketplaceDecision } = await import("@kiorly/vertical-framework");
      const { radiologyManifest } = await import("@kiorly/radiology-domain");
      const mode = resolveOperatingMode(radiologyManifest, ctx);
      if (!mode.verticalAvailable) throw new DomainError("VERTICAL_NOT_AVAILABLE", mode.unavailableReasons.join(","));
      if (channel === "KIORLY" && !marketplaceDecision(radiologyManifest, ctx).acceptNew) throw new DomainError("MARKETPLACE_CLOSED", "new marketplace bookings are not accepted");
      const pat = (await c.query("select 1 from patients where patient_key=$1", [i.patientKey])).rows[0]; if (!pat) throw new DomainError("NOT_FOUND", "patient");
      // referral or an approved walk-in
      let referral: ReferralRecord | null = null;
      if (i.referralId) {
        const cur = await loadReferral(c, i.referralId);
        if (cur.claimed !== p.orgId) throw new DomainError("REFERRAL_NOT_CLAIMED", "claim the referral first");
        if (await referralWithdrawn(c, i.referralId)) throw new DomainError("REFERRAL_WITHDRAWN", "the issuer cancelled or replaced this referral, or the patient withdrew consent");
        referral = cur.rec;
        if (referral.document.patientKey !== i.patientKey) throw new DomainError("PATIENT_MISMATCH", "referral belongs to another patient");
        const item = referral.document.items.find((x) => x.itemId === i.referralItemId);
        if (!item) throw new DomainError("UNKNOWN_ITEM", "referral item");
        if (item.modality !== svc.modality) throw new DomainError("MODALITY_MISMATCH", "service does not match the referred examination");
        if (item.fulfilledByExamIds.length) throw new DomainError("ITEM_ALREADY_FULFILLED", "already performed");
      } else {
        const allow = await getConfig<ModalityId[]>(c, p.orgId, "walk_in_modalities", []);
        if (!selfBookingAllowed(svc.modality, allow)) throw new DomainError("REFERRAL_REQUIRED", "this examination needs a referral");
      }
      const eq = await loadEquipment(c, i.equipmentId);
      const blockers = checkSlot(eq, svc.modality, { start: i.start, end: i.end }, [], eq.requiredQualification ? [eq.requiredQualification] : [], svc.branch_id);
      if (blockers.length) throw new DomainError("SLOT_UNAVAILABLE", blockers.join(","));
      const t = newTracked(bookingMachine, id);
      await c.query("insert into bookings(id,org_id,branch_id,department_id,service_id,modality,patient_key,referral_id,referral_item_id,channel,state,state_version,applied_keys,history,starts_at,ends_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,'[]','[]',$12,$13)", [id, p.orgId, svc.branch_id, svc.department_id, svc.id, svc.modality, i.patientKey, i.referralId ?? null, i.referralItemId ?? null, channel, t.state, i.start, i.end]);
      if (i.holdId) { await c.query("select pg_advisory_xact_lock(hashtext($1))", [`equip:${p.orgId}:${eq.id}`]); await consumeHold(c, p.orgId, i.holdId, { bookingId: id, equipmentId: eq.id, start: i.start, end: i.end, patientKey: i.patientKey }, now); } // S01: the held slot becomes the booking's
      await reserveSlot(c, p.orgId, eq, id, i.start, i.end); // exclusion constraint: concurrent requests cannot both win
      await c.query("insert into payments(id,org_id,booking_id,state,state_version,amount_minor) values($1,$2,$3,'UNPAID',0,$4)", [randomUUID(), p.orgId, id, svc.price_minor]);
      await audit(c, p.orgId, p.userId, "BOOKING_CREATED", "booking", id, { channel });
      return { bookingId: id, replayed: false };
    });
  }

  async function bookingEvent(p: Principal, bookingId: string, event: "confirm" | "check_in" | "mark_no_show" | "cancel" | "reject" | "complete", key: string) {
    requirePermission(p, "radiology.register");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const b = nf((await c.query("select * from bookings where id=$1", [bookingId])).rows[0], "booking");
      requirePermission(p, "radiology.register", b.department_id);
      const r = await transitionRow(c, "bookings", bookingMachine, bookingId, event, { key, actor: p.userId, at: now });
      if (!r.replayed) {
        if (["cancel", "reject", "mark_no_show"].includes(event)) await releaseSlot(c, bookingId);
        await audit(c, p.orgId, p.userId, `BOOKING_${event.toUpperCase()}`, "booking", bookingId);
        if (event === "confirm") await emit(c, p.orgId, "RadiologyAppointmentBooked", { bookingId, branchId: b.branch_id, channel: b.channel, patientKey: b.patient_key }, `RadiologyAppointmentBooked:${bookingId}`, now);
        if (event === "check_in") await emit(c, p.orgId, "RadiologyPatientCheckedIn", { bookingId, branchId: b.branch_id }, `RadiologyPatientCheckedIn:${bookingId}`, now);
      }
      return { state: r.tracked.state, replayed: r.replayed };
    });
  }

  async function reschedule(p: Principal, bookingId: string, i: { newBookingId: string; equipmentId: string; start: string; end: string }, key: string) {
    requirePermission(p, "radiology.register");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const b = nf((await c.query("select * from bookings where id=$1", [bookingId])).rows[0], "booking");
      // K2: a retried reschedule (double click, lost response) with the same new booking id is a replay. It used to fail on the primary key after the first one had moved the booking.
      if (b.state === "RESCHEDULED") {
        const prior = (await c.query("select 1 from bookings where id=$1 and patient_key=$2 and service_id=$3", [i.newBookingId, b.patient_key, b.service_id])).rowCount;
        if (prior) return { newBookingId: i.newBookingId, replayed: true };
      }
      const eq = await loadEquipment(c, i.equipmentId);
      const svc = await loadService(c, b.service_id);
      const blockers = checkSlot(eq, svc.modality, { start: i.start, end: i.end }, [], eq.requiredQualification ? [eq.requiredQualification] : [], svc.branch_id);
      if (blockers.length) throw new DomainError("SLOT_UNAVAILABLE", blockers.join(","));
      const t = newTracked(bookingMachine, i.newBookingId);
      await c.query("insert into bookings(id,org_id,branch_id,department_id,service_id,modality,patient_key,referral_id,referral_item_id,channel,state,state_version,applied_keys,history,starts_at,ends_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,'[]','[]',$12,$13)", [i.newBookingId, p.orgId, b.branch_id, b.department_id, b.service_id, b.modality, b.patient_key, b.referral_id, b.referral_item_id, b.channel, t.state, i.start, i.end]);
      await reserveSlot(c, p.orgId, eq, i.newBookingId, i.start, i.end);
      const pay = (await c.query("select * from payments where booking_id=$1", [bookingId])).rows[0];
      await c.query("update payments set booking_id=$2 where id=$1", [pay.id, i.newBookingId]); // payment follows the appointment
      const r = await transitionRow(c, "bookings", bookingMachine, bookingId, "reschedule", { key, actor: p.userId, at: now });
      if (!r.replayed) { await releaseSlot(c, bookingId); await audit(c, p.orgId, p.userId, "BOOKING_RESCHEDULED", "booking", bookingId, { to: i.newBookingId }); }
      return { newBookingId: i.newBookingId };
    });
  }

  /** Equipment breakdown: marks it out of service, frees nothing silently; every affected booking and exam is returned for rescheduling. */
  async function reportBreakdown(p: Principal, equipmentId: string, reason: string) {
    requirePermission(p, "radiology.equipment.manage");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await c.query("update equipment set status='OUT_OF_SERVICE' where id=$1", [equipmentId]);
      const slots = (await c.query("select s.booking_id, b.state from equipment_slots s join bookings b on b.id=s.booking_id where s.equipment_id=$1 and s.active and b.state in ('REQUESTED','CONFIRMED','CHECKED_IN') and upper(s.during) > $2", [equipmentId, now])).rows;
      const exams = (await c.query("select id from exams where equipment_id=$1 and state in ('SCHEDULED_ON_EQUIPMENT','IN_PROGRESS')", [equipmentId])).rows;
      for (const e of exams) await transitionRow(c, "exams", examMachine, e.id, "equipment_breakdown", { key: `breakdown:${equipmentId}:${now}`, actor: p.userId, at: now });
      await audit(c, p.orgId, p.userId, "EQUIPMENT_BREAKDOWN", "equipment", equipmentId, { reason, affectedBookings: slots.length });
      return { affectedBookings: slots.map((s) => s.booking_id as string), affectedExams: exams.map((e) => e.id as string) };
    });
  }

  // ================= Examinations =================
  async function createExam(p: Principal, bookingId: string) {
    requirePermission(p, "radiology.register");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const b = nf((await c.query("select * from bookings where id=$1", [bookingId])).rows[0], "booking");
      requirePermission(p, "radiology.register", b.department_id);
      if (!["CONFIRMED", "CHECKED_IN"].includes(b.state)) throw new DomainError("BOOKING_NOT_CONFIRMED", b.state);
      const ex = (await c.query("select id, accession from exams where booking_id=$1", [bookingId])).rows[0]; if (ex) return { examId: ex.id as string, accession: ex.accession as string };
      const org = (await c.query("update organizations set accession_seq = accession_seq + 1 where id=$1 returning org_code, accession_seq", [p.orgId])).rows[0];
      const accession = nextAccession(org.org_code, Number(org.accession_seq), new Date(now).getUTCFullYear());
      const id = randomUUID();
      await c.query("insert into exams(id,org_id,branch_id,department_id,booking_id,patient_key,referral_id,referral_item_id,modality,accession,equipment_id,state,state_version) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,(select equipment_id from equipment_slots where booking_id=$5),$11,0)", [id, p.orgId, b.branch_id, b.department_id, bookingId, b.patient_key, b.referral_id, b.referral_item_id, b.modality, accession, newTracked(examMachine, id).state]);
      await audit(c, p.orgId, p.userId, "EXAM_CREATED", "exam", id, { accession });
      return { examId: id, accession };
    });
  }
  /** Defence in depth next to the database trigger: the exam's patient is always its booking's patient (also catches rows created before the trigger existed). */
  async function assertExamPatientMatchesBooking(c: Tx, ex: Row) {
    const b = (await c.query("select patient_key from bookings where id=$1", [ex.booking_id])).rows[0];
    if (!b || b.patient_key !== ex.patient_key) throw new DomainError("EXAM_PATIENT_MISMATCH", "the examination's patient differs from its booking's patient");
  }
  const loadExam = async (c: Tx, p: Principal, id: string, perm: string) => {
    const e = nf((await c.query("select * from exams where id=$1", [id])).rows[0], "exam");
    requirePermission(p, perm, e.department_id); return e;
  };

  async function confirmIdentity(p: Principal, examId: string, proof: unknown) {
    requirePermission(p, "radiology.register");
    const now = d.now();
    const ex = await db.tenant(p.orgId, (c) => loadExam(c, p, examId, "radiology.register"));
    // who checked the ID is the signed-in user, never a value from the request body
    const ok = await d.patients.confirmIdentity(ex.patient_key, proof && typeof proof === "object" && !Array.isArray(proof) ? { ...(proof as Record<string, unknown>), checkedBy: p.userId } : proof);
    return db.tenant(p.orgId, async (c) => {
      if (ok) { await c.query("update exams set identity_confirmed=true where id=$1", [examId]); await audit(c, p.orgId, p.userId, "IDENTITY_CONFIRMED", "exam", examId); return { confirmed: true }; }
      const r = await transitionRow(c, "exams", examMachine, examId, "flag_identity_mismatch", { key: `idm:${examId}:${now}`, actor: p.userId, at: now });
      await audit(c, p.orgId, p.userId, "IDENTITY_MISMATCH", "exam", examId); return { confirmed: false, state: r.tracked.state };
    });
  }

  async function screen(p: Principal, examId: string, answers: Record<string, Answer>, decision?: { decision: "CLEARED" | "CLEARED_WITH_CONDITIONS" | "NOT_CLEARED"; reason: string; labResultRefs?: string[] }, contrast?: ContrastFacts) {
    requirePermission(p, "radiology.screen");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const ex = await loadExam(c, p, examId, "radiology.screen");
      const set = await screeningRulesFor(c, p.orgId);
      const ev = evaluateScreening(ex.modality, answers, set.rules);
      // R05 contrast safety (never a flag): the centre's approved thresholds; a stop is decided by a radiologist only
      const policy = await getConfig<ContrastPolicy | null>(c, p.orgId, "contrast_safety", null);
      const cs = contrast ? contrastSafety(contrast, policy, now) : null;
      if (cs && cs.status !== "NOT_PLANNED" && !MODALITIES[ex.modality as ModalityId]?.contrastPossible) throw new DomainError("INVALID_INPUT", `contrast is not given for ${ex.modality}`);
      if (!decision) return { evaluation: ev, decided: false, ...(cs ? { contrastSafety: cs } : {}) };
      if (cs?.status === "STOP_RADIOLOGIST_DECIDES" && decision.decision !== "NOT_CLEARED" && p.clinicalRole !== "RADIOLOGIST") throw new DomainError("CONTRAST_RADIOLOGIST_REQUIRED", `contrast is stopped (${cs.stops.join(", ")}): only a radiologist may clear it`);
      const dec = recordScreeningDecision(ev, { userId: p.userId, role: p.clinicalRole ?? "RECEPTIONIST", credentialVerified: p.credentialStatus === "VERIFIED" }, decision.decision, decision.reason, now, decision.labResultRefs ?? []);
      await c.query("update exams set screening=$2 where id=$1", [examId, JSON.stringify({ evaluation: ev, decision: dec, ...(set.source === "APPROVED_VERSIONS" ? { ruleVersions: set.versions } : {}), ...(cs ? { contrast: { ...contrast, safety: cs } } : {}) })]);
      const event = dec.decision === "NOT_CLEARED" ? "hold_screening" : "clear_screening";
      const r = await transitionRow(c, "exams", examMachine, examId, event, { key: `screen:${examId}:${now}:${dec.decision}`, actor: p.userId, at: now });
      await audit(c, p.orgId, p.userId, "SCREENING_DECIDED", "exam", examId, { decision: dec.decision, ...(set.source === "APPROVED_VERSIONS" ? { ruleVersions: set.versions } : {}) });
      return { evaluation: ev, decided: true, state: r.tracked.state, ...(cs ? { contrastSafety: cs } : {}) };
    });
  }

  async function scheduleOnEquipment(p: Principal, examId: string, equipmentId: string) {
    requirePermission(p, "radiology.acquire");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const ex = await loadExam(c, p, examId, "radiology.acquire");
      const slot = (await c.query("select equipment_id from equipment_slots where booking_id=$1 and active", [ex.booking_id])).rows[0];
      if (!slot || slot.equipment_id !== equipmentId) throw new DomainError("EQUIPMENT_NOT_BOOKED", "the booking holds a different machine or none");
      const eq = await loadEquipment(c, equipmentId);
      if (eq.status !== "IN_SERVICE") throw new DomainError("SLOT_UNAVAILABLE", "EQUIPMENT_NOT_IN_SERVICE");
      await c.query("update exams set equipment_id=$2 where id=$1", [examId, equipmentId]);
      const r = await transitionRow(c, "exams", examMachine, examId, "schedule_equipment", { key: `sched:${examId}:${equipmentId}:${ex.state_version}`, actor: p.userId, at: now });
      return { state: r.tracked.state };
    });
  }

  async function startExam(p: Principal, examId: string) {
    requirePermission(p, "radiology.acquire");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const ex = await loadExam(c, p, examId, "radiology.acquire");
      const b = nf((await c.query("select state from bookings where id=$1", [ex.booking_id])).rows[0], "booking");
      const eq = ex.equipment_id ? await loadEquipment(c, ex.equipment_id) : null;
      const equipmentBlockers: string[] = [];
      if (!eq) equipmentBlockers.push("NO_EQUIPMENT");
      else {
        if (eq.status !== "IN_SERVICE") equipmentBlockers.push("EQUIPMENT_NOT_IN_SERVICE");
        if (eq.requiredQualification && !(p.qualifications ?? []).includes(eq.requiredQualification)) equipmentBlockers.push("STAFF_NOT_QUALIFIED");
      }
      let ref: { state: any; trust: any } | null = null;
      if (ex.referral_id) {
        if (await referralWithdrawn(c, ex.referral_id)) throw new DomainError("REFERRAL_WITHDRAWN", "the issuer cancelled or replaced this referral, or the patient withdrew consent: the examination cannot start");
        const cur = await loadReferral(c, ex.referral_id); ref = { state: cur.rec.status.state, trust: cur.rec.trust };
      }
      const allow = await getConfig<ModalityId[]>(c, p.orgId, "walk_in_modalities", []);
      const decision = ex.screening?.decision?.decision ?? null;
      const pay = (await c.query("select state from payments where booking_id=$1", [ex.booking_id])).rows[0];
      const g = canStartExamination({ referral: ref, walkInAllowedForModality: selfBookingAllowed(ex.modality, allow), booking: b.state, exam: ex.state, patientIdentityConfirmed: ex.identity_confirmed, screeningDecision: decision, equipmentBlockers, payment: pay?.state });
      const pb = await protocolBlocker(c, p.orgId, { id: ex.id as string, modality: ex.modality as string }); // R04: an MR or CT the centre protocols needs an approved protocol first
      if (!g.allowed || pb) { const blockers = [...g.blockers, ...(pb ? [pb] : [])]; throw Object.assign(new DomainError("CANNOT_START", blockers.join(",")), { blockers }); }
      const r = await transitionRow(c, "exams", examMachine, examId, "start", { key: `start:${examId}`, actor: p.userId, at: now });
      if (!r.replayed) { await audit(c, p.orgId, p.userId, "EXAM_STARTED", "exam", examId); await emit(c, p.orgId, "RadiologyExaminationStarted", { examId, equipmentId: ex.equipment_id, modality: ex.modality }, `RadiologyExaminationStarted:${examId}`, now); }
      return { state: r.tracked.state };
    });
  }

  async function completeAcquisition(p: Principal, examId: string, outcome: "COMPLETE" | "INCOMPLETE") {
    requirePermission(p, "radiology.acquire");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const ex = await loadExam(c, p, examId, "radiology.acquire");
      const r = await transitionRow(c, "exams", examMachine, examId, outcome === "COMPLETE" ? "complete_acquisition" : "mark_incomplete", { key: `acq:${examId}:${outcome}`, actor: p.userId, at: now });
      if (!r.replayed && outcome === "COMPLETE") {
        await transitionRow(c, "bookings", bookingMachine, ex.booking_id, "complete", { key: `bk-complete:${ex.booking_id}`, actor: p.userId, at: now });
        await audit(c, p.orgId, p.userId, "EXAM_ACQUIRED", "exam", examId);
        await captureCharge(c, p.orgId, examId, now); // RIS billing hook: never gates a clinical step
        await emit(c, p.orgId, "RadiologyExaminationCompleted", { examId, modality: ex.modality }, `RadiologyExaminationCompleted:${examId}`, now);
      }
      return { state: r.tracked.state };
    });
  }
  async function repeatExam(p: Principal, examId: string, reason: string) {
    requirePermission(p, "radiology.acquire"); if (!reason?.trim()) throw new DomainError("REASON_REQUIRED", "reason");
    return db.tenant(p.orgId, async (c) => {
      await loadExam(c, p, examId, "radiology.acquire");
      const r = await transitionRow(c, "exams", examMachine, examId, "order_repeat", { key: `repeat:${examId}:${reason}`, actor: p.userId, at: d.now() });
      await audit(c, p.orgId, p.userId, "REPEAT_ORDERED", "exam", examId, { reason }); return { state: r.tracked.state };
    });
  }

  /** Study ingest. Corruption is rejected, duplicates are safe, PACS outage moves the exam to TRANSFER_FAILED for a retry, a patient mismatch holds the study. */
  async function ingestStudy(p: Principal, examId: string, study: { studyInstanceUid: string; seriesInstanceUid: string; patientKeyInStudy?: string; instances: { sopInstanceUid: string; bytes: Uint8Array; declaredSha256: string }[] }) {
    requirePermission(p, "radiology.acquire");
    const now = d.now();
    const ex = await db.tenant(p.orgId, async (c) => {
      const e = await loadExam(c, p, examId, "radiology.acquire");
      await assertExamPatientMatchesBooking(c, e);
      // a study is associated with exactly one exam (and so one patient): never overwrite or share another exam's study reference
      const owner = (await c.query("select exam_id from study_refs where org_id=$1 and study_instance_uid=$2", [p.orgId, study.studyInstanceUid])).rows[0];
      if (owner && owner.exam_id !== examId) throw new DomainError("STUDY_ASSOCIATED_WITH_OTHER_EXAM", "this study is already associated with another examination");
      return e;
    });
    const results: { sop: string; duplicate: boolean }[] = [];
    let newBytes = 0; // bytes this call added to the archive (a repeated instance adds nothing); recorded on the study reference for the storage overview
    const pacs = await pacsOf(p.orgId);
    try {
      for (const i of study.instances) {
        const r = await ingestInstance(pacs, i.bytes, { sopInstanceUid: i.sopInstanceUid, seriesInstanceUid: study.seriesInstanceUid, studyInstanceUid: study.studyInstanceUid, accessionNumber: ex.accession }, i.declaredSha256);
        results.push({ sop: i.sopInstanceUid, duplicate: r.duplicate });
        if (!r.duplicate) newBytes += i.bytes.byteLength;
      }
    } catch (e) {
      if (["PACS_UNAVAILABLE", "PACS_TIMEOUT"].includes((e as DomainError).code)) {
        await db.tenant(p.orgId, async (c) => { await transitionRow(c, "exams", examMachine, examId, "transfer_failed", { key: `tf:${examId}:${ex.state_version}`, actor: p.userId, at: now }).catch(() => undefined); await audit(c, p.orgId, p.userId, "TRANSFER_FAILED", "exam", examId); });
      }
      throw e;
    }
    const found = await pacs.findStudiesByAccession(ex.accession);
    const setAside = await db.tenant(p.orgId, async (q) => new Set((await q.query("select study_instance_uid from study_refs where exam_id=$1 and reconciliation='REJECTED'", [examId])).rows.map((r) => r.study_instance_uid as string)));
    if (setAside.has(study.studyInstanceUid)) throw new DomainError("STUDY_REJECTED_FOR_EXAM", "this study was set aside for this examination");
    const outcome = reconcileStudy({ accessionNumber: ex.accession, patientKey: ex.patient_key }, found.filter((s) => !setAside.has(s.studyInstanceUid)).map((s) => ({ ...s, patientKey: s.patientKey === "UNKNOWN" ? (study.patientKeyInStudy ?? ex.patient_key) : s.patientKey })));
    return db.tenant(p.orgId, async (c) => {
      const cur = await loadExam(c, p, examId, "radiology.acquire");
      await c.query("insert into study_refs(org_id,exam_id,study_instance_uid,accession,instance_count,reconciliation,bytes) values($1,$2,$3,$4,$5,$6,$7) on conflict (org_id,study_instance_uid) do update set instance_count=excluded.instance_count, reconciliation=excluded.reconciliation, bytes = case when study_refs.bytes is null and study_refs.instance_count > 0 then null else coalesce(study_refs.bytes,0) + excluded.bytes end where study_refs.exam_id=excluded.exam_id", [p.orgId, examId, study.studyInstanceUid, ex.accession, found.find((s) => s.studyInstanceUid === study.studyInstanceUid)?.instanceCount ?? 0, outcome, newBytes]);
      if (outcome !== "MATCHED") {
        if (cur.state === "ACQUIRED") await transitionRow(c, "exams", examMachine, examId, "study_mismatch", { key: `sm:${examId}:${cur.state_version}:${outcome}`, actor: p.userId, at: now });
        await audit(c, p.orgId, p.userId, "STUDY_RECONCILIATION_FAILED", "exam", examId, { outcome });
        return { outcome, state: "STUDY_HOLD", results };
      }
      let state = cur.state;
      if (cur.state === "ACQUIRED") { state = (await transitionRow(c, "exams", examMachine, examId, "images_received", { key: `ir:${examId}`, actor: p.userId, at: now })).tracked.state; await emit(c, p.orgId, "ImagingStudyReceived", { examId, studyInstanceUidHash: sha256(study.studyInstanceUid), instanceCount: results.length }, `ImagingStudyReceived:${examId}`, now); }
      await audit(c, p.orgId, p.userId, "STUDY_INGESTED", "exam", examId, { instances: results.length });
      return { outcome, state, results };
    });
  }
  async function retryTransfer(p: Principal, examId: string) {
    requirePermission(p, "radiology.acquire");
    return db.tenant(p.orgId, async (c) => { await loadExam(c, p, examId, "radiology.acquire"); const r = await transitionRow(c, "exams", examMachine, examId, "retry_transfer", { key: `rt:${examId}:${d.now()}`, actor: p.userId, at: d.now() }); return { state: r.tracked.state }; });
  }

  /** Manual upload for sites without machine integration: type allow-list by magic bytes, size cap, hash check. Everything else is rejected. */
  const MAGIC: { name: string; test: (b: Uint8Array) => boolean }[] = [
    { name: "DICOM", test: (b) => b.length > 132 && Buffer.from(b.subarray(128, 132)).toString("latin1") === "DICM" },
    { name: "PDF", test: (b) => Buffer.from(b.subarray(0, 5)).toString("latin1") === "%PDF-" },
    { name: "JPEG", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { name: "PNG", test: (b) => b[0] === 0x89 && Buffer.from(b.subarray(1, 4)).toString("latin1") === "PNG" },
  ];
  const pacsKind = (a: { name?: string }) => a.name ?? "fixture";
  /** Study, Series and SOP Instance UIDs (and Patient ID) from a DICOM Part 10 file; null when it is not decodable or a UID is not a valid DICOM UID. */
  function dicomIds(bytes: Uint8Array): { study: string; series: string; sop: string; patientId?: string } | null {
    try {
      const { meta, data } = decodePart10(bytes);
      const study = str(data, tag(0x20, 0x0d)), series = str(data, tag(0x20, 0x0e)), sop = str(data, tag(0x08, 0x18)) ?? str(meta, tag(0x02, 0x03));
      if (!study || !series || !sop || ![study, series, sop].every(isDicomUid)) return null;
      const patientId = str(data, tag(0x10, 0x20))?.trim();
      return { study, series, sop, ...(patientId ? { patientId } : {}) };
    } catch { return null; }
  }
  async function manualUpload(p: Principal, examId: string, file: { bytes: Uint8Array; declaredSha256: string }) {
    requirePermission(p, "radiology.acquire");
    if (file.bytes.byteLength === 0 || file.bytes.byteLength > 512 * 1024 * 1024) throw new DomainError("UPLOAD_SIZE", "empty or over the size limit");
    const kind = MAGIC.find((m) => m.test(file.bytes))?.name;
    if (!kind) throw new DomainError("UPLOAD_TYPE_REJECTED", "only DICOM, PDF, JPEG and PNG are accepted");
    const ex = await db.tenant(p.orgId, (c) => loadExam(c, p, examId, "radiology.acquire"));
    await d.providerWiring?.scanUpload(p.orgId, examId, `exam-${examId}`, file.bytes); // E47: with radiology.upload_scan ON only a verified-clean file is stored (fail closed); OFF = unchanged
    const uid = `manual.${ex.accession}`; const sop = `${uid}.${integrity(file.bytes).slice(0, 16)}`;
    if (kind === "DICOM") {
      // A real archive (DICOMweb) stores the file under ITS OWN UIDs, so they are read from the file (Part 10); a file that cannot be read is refused there.
      // The in-process fixture archive keeps the earlier synthetic identifiers for files that are DICOM-shaped but not decodable (test data).
      const ids = dicomIds(file.bytes);
      if (!ids && pacsKind(await pacsOf(p.orgId)) === "dicomweb") throw new DomainError("UPLOAD_TYPE_REJECTED", "not a readable DICOM Part 10 file (Study, Series and SOP Instance UIDs are required)");
      // PACS outage fallback: the image reaches the examination exactly like a PACS-delivered study (reconciled, linked, IMAGES_RECEIVED, event), never a side store
      const r = await ingestStudy(p, examId, { studyInstanceUid: ids?.study ?? uid, seriesInstanceUid: ids?.series ?? `${uid}.s`, ...(ids?.patientId ? { patientKeyInStudy: ids.patientId } : {}), instances: [{ sopInstanceUid: ids?.sop ?? sop, bytes: file.bytes, declaredSha256: file.declaredSha256 }] });
      const duplicate = r.results.every((x) => x.duplicate);
      await db.tenant(p.orgId, (c) => audit(c, p.orgId, p.userId, "MANUAL_UPLOAD", "exam", examId, { kind, duplicate, outcome: r.outcome }));
      return { kind, duplicate, outcome: r.outcome, state: r.state };
    }
    const pacs = await pacsOf(p.orgId);
    const r = await ingestInstance(pacs, file.bytes, { sopInstanceUid: sop, seriesInstanceUid: `${uid}.s`, studyInstanceUid: uid, accessionNumber: ex.accession }, file.declaredSha256);
    await db.tenant(p.orgId, (c) => audit(c, p.orgId, p.userId, "MANUAL_UPLOAD", "exam", examId, { kind, duplicate: r.duplicate }));
    return { kind, duplicate: r.duplicate };
  }

  async function qualityControl(p: Principal, examId: string, pass: boolean) {
    requirePermission(p, "radiology.acquire");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const ex = await loadExam(c, p, examId, "radiology.acquire");
      const r = await transitionRow(c, "exams", examMachine, examId, pass ? "qc_pass" : "qc_fail", { key: `qc:${examId}:${pass}`, actor: p.userId, at: now });
      if (!r.replayed) {
        await emit(c, p.orgId, "ImagingQualityCheckCompleted", { examId, result: pass ? "PASS" : "FAIL" }, `ImagingQualityCheckCompleted:${examId}:${pass}`, now);
        if (pass && ex.referral_id) {
          const cur = await loadReferral(c, ex.referral_id, true);
          const rec = recordFulfilment(cur.rec, ex.referral_item_id, examId, p.userId, now);
          await saveReferral(c, rec, cur.issuer, cur.claimed);
        }
        await audit(c, p.orgId, p.userId, pass ? "QC_PASSED" : "QC_FAILED", "exam", examId);
      }
      return { state: r.tracked.state };
    });
  }

  // ================= Reports =================
  const loadReport = async (c: Tx, reportId: string) => {
    const r = nf((await c.query("select * from reports where id=$1", [reportId])).rows[0], "report");
    const v = nf((await c.query("select data from report_versions where report_id=$1 and version_no=$2 for update", [reportId, r.current_version])).rows[0], "report version");
    return { report: r, version: v.data as ReportVersion };
  };
  const saveVersion = (c: Tx, orgId: string, v: ReportVersion) => c.query("insert into report_versions(report_id,version_no,org_id,state,data) values($1,$2,$3,$4,$5) on conflict (report_id,version_no) do update set state=excluded.state, data=excluded.data", [v.reportId, v.versionNo, orgId, v.state.state, JSON.stringify(v)]);

  async function assignReport(p: Principal, examId: string, radiologistId: string) {
    requirePermission(p, "radiology.report");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const ex = await loadExam(c, p, examId, "radiology.report");
      if (ex.state !== "QC_PASSED") throw new DomainError("QC_NOT_PASSED", "a report starts after quality control");
      const ex2 = (await c.query("select id from reports where exam_id=$1", [examId])).rows[0]; if (ex2) return { reportId: ex2.id as string };
      const id = randomUUID(); const v = createReport(id, radiologistId, now);
      await c.query("insert into reports(id,org_id,exam_id,assignee) values($1,$2,$3,$4)", [id, p.orgId, examId, radiologistId]);
      await saveVersion(c, p.orgId, v); await audit(c, p.orgId, p.userId, "REPORT_ASSIGNED", "report", id, { radiologistId });
      return { reportId: id };
    });
  }
  const requireAssignee = (p: Principal, rep: Row) => { if (rep.assignee !== p.userId) throw new DomainError("NOT_ASSIGNED_RADIOLOGIST", "only the assigned radiologist edits this report"); };

  async function saveReportDraft(p: Principal, reportId: string, content: ReportContent, aiAssisted = false) {
    requirePermission(p, "radiology.report");
    return db.tenant(p.orgId, async (c) => {
      const { report, version } = await loadReport(c, reportId); requireAssignee(p, report);
      if (content?.structured !== undefined) { // R02: a coded assessment, checked against the exam's modality and sealed with the text
        await requireFeature(c, p.orgId, "radiology.structured_reporting");
        const mod = (await c.query("select modality from exams where id=$1", [report.exam_id])).rows[0]?.modality as ModalityId;
        content = { ...content, structured: checkStructured(content.structured, mod) };
      }
      if (content?.keyImages !== undefined) { // R08: only images of this examination's own (matched) study
        const uids = (await c.query("select study_instance_uid from study_refs where org_id=$1 and exam_id=$2 and reconciliation='MATCHED'", [p.orgId, report.exam_id])).rows.map((r) => r.study_instance_uid as string);
        const ki = checkKeyImages(content.keyImages, uids); content = { ...content, keyImages: ki }; if (!ki.length) delete (content as { keyImages?: unknown }).keyImages;
      }
      const v = saveDraft(version, content, { aiAssisted }); await saveVersion(c, p.orgId, v); return { versionNo: v.versionNo, draftSaves: v.draftSaves };
    });
  }
  async function confirmAi(p: Principal, reportId: string) {
    requirePermission(p, "radiology.report");
    return db.tenant(p.orgId, async (c) => { const { report, version } = await loadReport(c, reportId); requireAssignee(p, report); await saveVersion(c, p.orgId, confirmAiReviewed(version)); await audit(c, p.orgId, p.userId, "AI_CONTENT_REVIEWED", "report", reportId); return { ok: true }; });
  }
  async function submitReportForReview(p: Principal, reportId: string) {
    requirePermission(p, "radiology.report");
    return db.tenant(p.orgId, async (c) => { const { report, version } = await loadReport(c, reportId); requireAssignee(p, report); const v = submitForReview(version, p.userId, d.now()); await saveVersion(c, p.orgId, v); return { state: v.state.state }; });
  }
  async function signReportApi(p: Principal, reportId: string) {
    requirePermission(p, "radiology.sign");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const { report, version } = await loadReport(c, reportId); requireAssignee(p, report);
      const policy = await getConfig<{ peerReviewRequired?: boolean }>(c, p.orgId, "release_policy", {});
      // S12: signing rights come from the centre's credential register (licence + syndicate registration, in date, verified by another person), never the token
      const cred = await credentialStanding(c, p.orgId, p.userId, "report-signing", now);
      const signer: Signer = { userId: p.userId, role: p.clinicalRole === "RADIOLOGIST" ? "RADIOLOGIST" : p.role === "SERVICE" ? "SYSTEM" : "RADIOGRAPHER", credentialStatus: cred.credentialStatus, licenceExpiresAt: cred.licenceExpiresAt, automated: p.role === "SERVICE" };
      if (policy.peerReviewRequired && version.state.state === "IN_REVIEW") {
        const ok = (await c.query("select 1 from report_peer_reviews where report_id=$1 and version_no=$2 and decision='APPROVED' and reviewer<>$3 limit 1", [reportId, version.versionNo, report.assignee])).rowCount;
        if (!ok) throw new DomainError("PEER_REVIEW_REQUIRED", "an approving peer review by another radiologist is required before signing");
      }
      const v = signReport(version, signer, now, { peerReviewRequired: !!policy.peerReviewRequired });
      await saveVersion(c, p.orgId, v);
      if (v.state.state === "SIGNED" && version.state.state !== "SIGNED") {
        await audit(c, p.orgId, p.userId, "REPORT_SIGNED", "report", reportId, { versionNo: v.versionNo });
        await emit(c, p.orgId, "RadiologyReportSigned", { reportId, versionNo: v.versionNo, contentHash: v.seal!.contentHash }, `RadiologyReportSigned:${reportId}:${v.versionNo}`, now);
        // R02: the centre's approved follow-up for the coded category (none without a rule; one per report and scheme, a later version updates it)
        const sa = v.content.structured;
        if (sa && await featureOn(c, p.orgId, "radiology.structured_reporting")) {
          const fu = followupFor(sa, await getConfig<FollowupRule[]>(c, p.orgId, "structured_followup", []), now);
          if (fu) {
            const ex = (await c.query("select patient_key from exams where id=$1", [report.exam_id])).rows[0];
            await c.query(`insert into report_followups(org_id,id,report_id,exam_id,patient_key,scheme,category,action,interval_months,modality,due_on,rule_approved_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
              on conflict (org_id, report_id, scheme) do update set category=excluded.category, action=excluded.action, interval_months=excluded.interval_months, modality=excluded.modality, due_on=excluded.due_on, rule_approved_by=excluded.rule_approved_by where report_followups.status='OPEN'`,
              [p.orgId, `fu_${reportId}_${sa.scheme}`, reportId, report.exam_id, ex.patient_key, sa.scheme, sa.category, fu.action, fu.intervalMonths ?? null, fu.modality ?? null, fu.dueOn, fu.approvedBy]);
            await audit(c, p.orgId, p.userId, "FOLLOWUP_CREATED", "report", reportId, { scheme: sa.scheme, category: sa.category, action: fu.action });
          }
        }
      }
      return { state: v.state.state, contentHash: v.seal?.contentHash };
    });
  }
  async function releaseReportApi(p: Principal, reportId: string) {
    requirePermission(p, "radiology.release");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const { report, version } = await loadReport(c, reportId);
      const ex = nf((await c.query("select * from exams where id=$1", [report.exam_id])).rows[0], "exam"); requirePermission(p, "radiology.release", ex.department_id);
      // a retry of a release that already happened (lost response, double click) is a replay: nothing is written, sent or audited a second time
      if (version.state.state === "RELEASED") return { state: "RELEASED" as const, referrerNotified: false, replayed: true };
      const pay = (await c.query("select state from payments where booking_id=$1", [ex.booking_id])).rows[0];
      const policy = await getConfig<{ releaseRequiresPayment?: boolean }>(c, p.orgId, "release_policy", {});
      const crit = (await c.query("select 1 from critical_findings where report_id=$1", [reportId])).rowCount! > 0;
      const g = canReleaseReport({ report: version.state.state, payment: pay?.state ?? "UNPAID", releaseRequiresPayment: !!policy.releaseRequiresPayment, criticalFinding: crit, sealValid: verifySeal(version) });
      if (!g.allowed) throw Object.assign(new DomainError("CANNOT_RELEASE", g.blockers.join(",")), { blockers: g.blockers });
      const v = releaseReport(version, p.userId, now); await saveVersion(c, p.orgId, v);
      if (v.supersedesVersionNo && v.kind === "AMENDMENT") {
        const prev = (await c.query("select data from report_versions where report_id=$1 and version_no=$2", [reportId, v.supersedesVersionNo])).rows[0].data as ReportVersion;
        await saveVersion(c, p.orgId, applySignedRevision(prev, { ...v, state: { ...v.state, state: "SIGNED" } }, p.userId, now));
        await emit(c, p.orgId, "RadiologyReportAmended", { reportId, versionNo: v.versionNo, supersedesVersionNo: v.supersedesVersionNo }, `RadiologyReportAmended:${reportId}:${v.versionNo}`, now);
      }
      await audit(c, p.orgId, p.userId, "REPORT_RELEASED", "report", reportId, { versionNo: v.versionNo });
      await d.onReportReleased?.(c, p, { reportId, versionNo: v.versionNo, examId: ex.id });
      // contracts 1.19.0 needs patientRef, contentHash and releasedAt. patientRef is the patient's per-centre Kiorly reference (Passport link), never the local key;
      // a patient with no Kiorly link has no Kiorly reader, so the event is then kept local (outbox.ts).
      const kxRef = (await c.query("select kiorly_passport_ref from patients where patient_key=$1", [ex.patient_key])).rows[0]?.kiorly_passport_ref as string | null | undefined;
      await emit(c, p.orgId, "RadiologyReportReleased", { reportId, versionNo: v.versionNo, patientKey: ex.patient_key, contentHash: v.seal!.contentHash, releasedAt: now, ...(kxRef ? { patientRef: kxRef } : {}) }, `RadiologyReportReleased:${reportId}:${v.versionNo}`, now);
      let notified = false;
      if (ex.referral_id) {
        const cur = await loadReferral(c, ex.referral_id); const to = cur.rec.document.referrer?.practitionerId;
        if (to) notified = (await d.notify.send({ idempotencyKey: `report-released:${reportId}:${v.versionNo}`, recipientUserId: to, template: "radiology_report_released", channel: "EMAIL", data: { reportId }, orgId: p.orgId }).catch(() => ({ delivered: false }))).delivered;
      }
      return { state: v.state.state, referrerNotified: notified };
    });
  }
  async function amendReportApi(p: Principal, reportId: string, kind: "AMENDMENT" | "ADDENDUM", reason: string) {
    requirePermission(p, "radiology.report");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const { report, version } = await loadReport(c, reportId); requireAssignee(p, report);
      const { next } = startRevision(version, kind, reason, p.userId, now);
      await saveVersion(c, p.orgId, next); await c.query("update reports set current_version=$2 where id=$1", [reportId, next.versionNo]);
      await audit(c, p.orgId, p.userId, `REPORT_${kind}_STARTED`, "report", reportId, { reason, versionNo: next.versionNo });
      return { versionNo: next.versionNo };
    });
  }
  async function getReport(p: Principal, reportId: string) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => {
      const r = nf((await c.query("select r.*, e.department_id, e.modality from reports r join exams e on e.id=r.exam_id where r.id=$1", [reportId])).rows[0], "report");
      requirePermission(p, "radiology.view", r.department_id);
      const versions = (await c.query("select data from report_versions where report_id=$1 order by version_no", [reportId])).rows.map((x) => x.data as ReportVersion);
      return { reportId, examId: r.exam_id, modality: r.modality, currentVersion: r.current_version, versions: versions.map((v) => ({ versionNo: v.versionNo, kind: v.kind, state: v.state.state, content: v.content, seal: v.seal })) };
    });
  }
  /** Patients see only RELEASED versions of their own reports, in the tenant they hold a token for. */
  async function patientReports(p: Principal) {
    requireRole(p, "PATIENT"); if (!p.patientKey) throw new DomainError("FORBIDDEN", "no patient identity");
    return db.tenant(p.orgId, async (c) => {
      const rows = (await c.query("select distinct on (v.report_id) v.report_id, v.version_no, v.data from report_versions v join reports r on r.id=v.report_id join exams e on e.id=r.exam_id where e.patient_key=$1 and v.state='RELEASED' order by v.report_id, v.version_no desc", [p.patientKey])).rows;
      return rows.map((r) => ({ reportId: r.report_id as string, versionNo: r.version_no as number, content: (r.data as ReportVersion).content }));
    });
  }

  // ================= Critical findings =================
  async function raiseCritical(p: Principal, reportId: string, i: { description: string; responsibleClinicianId: string; channels: Channel[]; chain: { level: number; recipientUserId: string; ackWithinMinutes: number }[] }) {
    requirePermission(p, "radiology.report");
    const now = d.now(); const id = randomUUID();
    const f = raiseCriticalFinding({ id, reportId, description: i.description, raisedBy: p.userId, raisedAt: now, responsibleClinicianId: i.responsibleClinicianId, channels: i.channels, chain: i.chain });
    // local first (ADR-101 rule 5): the finding row, its worklist flag and the escalation clock are committed before anything is sent or queued
    await db.tenant(p.orgId, async (c) => {
      nf((await c.query("select 1 from reports where id=$1", [reportId])).rows[0], "report");
      await c.query("insert into critical_findings(id,org_id,report_id,data) values($1,$2,$3,$4)", [id, p.orgId, reportId, JSON.stringify({ ...f, deliveryFailures: [] })]);
    });
    const hubCarriesPush = (await d.commsMode?.(p.orgId).catch(() => "off" as const)) === "primary";
    const failures: string[] = [];
    for (const ch of f.channels) {
      if (ch === "PUSH" && !hubCarriesPush && (await d.providerWiring?.pushToUser(p.orgId, f.responsibleClinicianId, { findingId: id }))) continue; // E38: a real push counts as delivered (OFF = unchanged)
      const out = await d.notify.send({ idempotencyKey: `cf:${id}:L0:${ch}`, recipientUserId: f.responsibleClinicianId, template: "radiology_critical_finding", channel: ch as "PUSH" | "SMS" | "PHONE_CALL" | "EMAIL", data: { findingId: id }, orgId: p.orgId }).catch(() => ({ delivered: false }));
      if (!out.delivered) failures.push(ch);
    }
    return db.tenant(p.orgId, async (c) => {
      if (failures.length) await c.query("update critical_findings set data = jsonb_set(data, '{deliveryFailures}', $2::jsonb) where id=$1", [id, JSON.stringify(failures)]);
      await audit(c, p.orgId, p.userId, "CRITICAL_FINDING_RAISED", "critical_finding", id, { failures });
      return { findingId: id, deliveryFailures: failures };
    });
  }
  async function acknowledgeCriticalApi(p: Principal, findingId: string) {
    return db.tenant(p.orgId, async (c) => {
      const row = nf((await c.query("select * from critical_findings where id=$1 for update", [findingId])).rows[0], "finding");
      const f = acknowledgeCritical(row.data as CriticalFinding, p.userId, d.now());
      await c.query("update critical_findings set data=$2, acknowledged=true where id=$1", [findingId, JSON.stringify(f)]);
      await audit(c, p.orgId, p.userId, "CRITICAL_FINDING_ACKNOWLEDGED", "critical_finding", findingId);
      await emit(c, p.orgId, "CriticalFindingAcknowledged", { findingId, reportId: f.reportId, acknowledgedBy: p.userId }, `CriticalFindingAcknowledged:${findingId}`, d.now());
      return { acknowledgedBy: f.acknowledgedBy };
    });
  }
  /** Background worker: escalates unacknowledged findings; a failed send is retried on the next tick; past the chain a manual phone fallback is flagged. */
  async function escalationTick(): Promise<{ escalated: number; manualFallback: number; sendFailures: number }> {
    const now = d.now(); const out = { escalated: 0, manualFallback: 0, sendFailures: 0 };
    const rows = await db.system(async (c) => (await c.query("select id, org_id, data from critical_findings where acknowledged=false")).rows);
    for (const r of rows) {
      const f = r.data as CriticalFinding & { manualFallbackRequired?: boolean };
      const due = escalationDue(f, now);
      if (due.action === "ESCALATE") {
        const ch = (f.channels.find((x) => x !== "PUSH") ?? "SMS") as "SMS" | "PHONE_CALL" | "EMAIL";
        const sent = await d.notify.send({ idempotencyKey: `cf:${f.id}:L${due.toLevel}`, recipientUserId: due.recipientUserId!, template: "radiology_critical_finding_escalation", channel: ch, data: { findingId: f.id }, orgId: r.org_id }).catch(() => ({ delivered: false }));
        // a level that could not be reached raises the human phone fallback on the staff list at once ("phone now"), instead of only retrying silently.
        // A transient failure retries the same level on the next tick; a request durably queued for the hub (ADR-101) counts as escalated, never as delivered.
        const undelivered = !sent.delivered; if (undelivered) out.sendFailures++;
        if (undelivered && !(sent as { queued?: boolean }).queued) {
          if ((f as { deliveryStalledAtLevel?: number }).deliveryStalledAtLevel !== due.toLevel) await db.tenant(r.org_id, async (c) => { await c.query("update critical_findings set data=$2 where id=$1", [f.id, JSON.stringify({ ...f, deliveryStalledAtLevel: due.toLevel })]); await audit(c, r.org_id, "system", "CRITICAL_FINDING_DELIVERY_STALLED", "critical_finding", f.id, { level: due.toLevel }); });
          continue;
        }
        await db.tenant(r.org_id, async (c) => { await c.query("update critical_findings set data=$2 where id=$1", [f.id, JSON.stringify({ ...f, escalatedToLevel: due.toLevel, ...(undelivered ? { deliveryStalledAtLevel: due.toLevel } : {}) })]); await audit(c, r.org_id, "system", "CRITICAL_FINDING_ESCALATED", "critical_finding", f.id, { toLevel: due.toLevel }); await emit(c, r.org_id, "RadiologyCriticalFindingEscalated", { findingId: f.id, reportId: f.reportId, toLevel: due.toLevel!, escalatedAt: now }, `RadiologyCriticalFindingEscalated:${f.id}:${due.toLevel}`, now); });
        out.escalated++;
      } else if (due.action === "MANUAL_FALLBACK_REQUIRED" && !f.manualFallbackRequired) {
        await db.tenant(r.org_id, async (c) => { await c.query("update critical_findings set data=$2 where id=$1", [f.id, JSON.stringify({ ...f, manualFallbackRequired: true })]); await audit(c, r.org_id, "system", "CRITICAL_FINDING_MANUAL_FALLBACK_REQUIRED", "critical_finding", f.id); });
        out.manualFallback++;
      }
    }
    return out;
  }

  // ================= Payments (mirror of Kiorly Pay; Radiology never moves money) =================
  async function payApi(p: Principal, bookingId: string, how: "CASH" | "ONLINE" | "DEPOSIT", key: string) {
    requirePermission(p, "radiology.register");
    const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const pay = nf((await c.query("select * from payments where booking_id=$1 for update", [bookingId])).rows[0], "payment");
      if (how === "ONLINE" && (await flagOn(c, p.orgId, "radiology.kiorly_pay"))) throw new DomainError("USE_KIORLY_PAY", "online payments go through Kiorly Pay (start an online payment for this booking)");
      if (how === "ONLINE") {
        try { const ch = await d.pay.createCharge({ idempotencyKey: `pay:${key}`, organizationId: p.orgId, bookingId, amountMinor: Number(pay.amount_minor), currency: "EGP" }); await c.query("update payments set charge_ref=$2 where id=$1", [pay.id, ch.chargeId]); }
        catch { const r = await transitionRow(c, "payments", paymentMachine, pay.id, "payment_failed", { key: `pf:${key}`, actor: p.userId, at: now }); await audit(c, p.orgId, p.userId, "PAYMENT_FAILED", "payment", pay.id); return { state: r.tracked.state }; }
      }
      const r = await transitionRow(c, "payments", paymentMachine, pay.id, how === "DEPOSIT" ? "pay_deposit" : "pay_full", { key: `pay:${key}`, actor: p.userId, at: now });
      if (!r.replayed) {
        const after = (await c.query("update payments set paid_minor = case when $2='DEPOSIT' then amount_minor/2 else amount_minor end where id=$1 returning paid_minor", [pay.id, how])).rows[0];
        await audit(c, p.orgId, p.userId, "PAYMENT_RECORDED", "payment", pay.id, { how });
        const delta = Number(after.paid_minor) - Number(pay.paid_minor); // E31 Gate D: only the money that actually moved is posted (a balance after a deposit)
        if (delta > 0) await postLedger(c, p.orgId, { postingKey: `payment:${pay.id}:${key}`, kind: "PAYMENT", debit: `CASH:${how}`, credit: "PATIENT_DEPOSITS", amountMinor: delta, currency: "EGP", sourceType: "booking", sourceId: bookingId });
      }
      return { state: r.tracked.state, replayed: r.replayed };
    });
  }
  async function refund(p: Principal, bookingId: string, amountMinor: number, key: string) {
    requirePermission(p, "radiology.finance.view");
    return db.tenant(p.orgId, async (c) => {
      const pay = nf((await c.query("select * from payments where booking_id=$1 for update", [bookingId])).rows[0], "payment");
      const paid = Number(pay.paid_minor), already = Number(pay.refunded_minor);
      // a retry with the same key is a replay: answered with the recorded state before the amount check (the check would wrongly refuse it once the first refund exhausted the payment)
      if ((pay.applied_keys as string[]).includes(`refund:${key}`)) return { state: pay.state as string, replayed: true };
      if (!Number.isInteger(amountMinor) || amountMinor <= 0 || already + amountMinor > paid) throw new DomainError("REFUND_EXCEEDS_PAID", "refund exceeds the amount paid");
      await useRefundApproval(c, p.orgId, bookingId, amountMinor, `refund:${pay.id}:${key}:`, d.now()); // before any money moves
      if (pay.charge_ref) await d.pay.refund({ idempotencyKey: `refund:${key}`, chargeId: pay.charge_ref, amountMinor });
      const full = already + amountMinor === paid;
      const r = await transitionRow(c, "payments", paymentMachine, pay.id, full ? "refund_full" : "refund_part", { key: `refund:${key}`, actor: p.userId, at: d.now() });
      if (!r.replayed) {
        await c.query("update payments set refunded_minor = refunded_minor + $2 where id=$1", [pay.id, amountMinor]); await audit(c, p.orgId, p.userId, "REFUND", "payment", pay.id, { amountMinor });
        // E31 Gate D: money goes back the way it came. The refund is split across the payments it returns, latest first, each part mirroring its payment
        // (accounts swapped) and never taking more from a cash account than that payment put in, so no cash account goes negative.
        const posted = (await c.query("select posting_key, debit_account, credit_account, kind, amount_minor, mirrors_key from ledger_entries where org_id=$1 and source_type='booking' and source_id=$2 order by id", [p.orgId, bookingId])).rows;
        const left = new Map<string, number>(); for (const x of posted) if (x.kind === "PAYMENT") left.set(x.posting_key, Number(x.amount_minor));
        for (const x of posted) if (x.kind === "REFUND" && x.mirrors_key && left.has(x.mirrors_key)) left.set(x.mirrors_key, left.get(x.mirrors_key)! - Number(x.amount_minor));
        let due = amountMinor; let part = 0;
        for (const x of [...posted].reverse()) {
          if (x.kind !== "PAYMENT" || due <= 0 || String(x.debit_account).startsWith("PSP:")) continue; /* online money is refunded through Kiorly Pay only */ const take = Math.min(due, left.get(x.posting_key) ?? 0); if (take <= 0) continue;
          await postLedger(c, p.orgId, { postingKey: `refund:${pay.id}:${key}:${part++}`, kind: "REFUND", debit: "PATIENT_DEPOSITS", credit: x.debit_account, amountMinor: take, currency: "EGP", sourceType: "booking", sourceId: bookingId, mirrorsKey: x.posting_key });
          due -= take;
        }
        if (due > 0) throw new DomainError("REFUND_EXCEEDS_PAID", "refund exceeds the amount paid"); // unreachable while paid_minor and the ledger agree; rolls back if they ever do not
      }
      return { state: r.tracked.state, replayed: r.replayed };
    });
  }
  async function financeSummary(p: Principal) {
    requirePermission(p, "radiology.finance.view");
    return db.tenant(p.orgId, async (c) => (await c.query("select b.modality, b.channel, b.branch_id, count(*)::int bookings, coalesce(sum(pa.paid_minor - pa.refunded_minor),0)::bigint net_minor from bookings b join payments pa on pa.booking_id=b.id group by 1,2,3 order by 1,2,3")).rows);
  }

  /** Read-only day schedule: one row per active equipment slot that day. No patient details, only opaque ids and times. */
  async function daySchedule(p: Principal, date: string) {
    requirePermission(p, "radiology.view");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new DomainError("DATE_INVALID", "date must be YYYY-MM-DD");
    return db.tenant(p.orgId, async (c) => {
      const dep = p.departmentIds === "*" ? null : p.departmentIds;
      return (await c.query("select b.id booking_id, b.modality, b.state, b.starts_at, b.ends_at, to_char(b.starts_at at time zone o.timezone, 'HH24:MI') starts_local, to_char(b.ends_at at time zone o.timezone, 'HH24:MI') ends_local, s.equipment_id, e.name equipment_name from equipment_slots s join bookings b on b.id=s.booking_id join equipment e on e.id=s.equipment_id join organizations o on o.id=s.org_id where s.active and s.during && tstzrange(($1::date::timestamp at time zone (select timezone from organizations where id=s.org_id)), (($1::date + 1)::timestamp at time zone (select timezone from organizations where id=s.org_id))) and ($2::text[] is null or b.department_id = any($2)) order by e.name, b.starts_at", [date, dep])).rows;
    });
  }

  // ================= Secure image access =================
  async function issueImageAccess(p: Principal, examId: string) {
    requirePermission(p, "radiology.images.view");
    return db.tenant(p.orgId, async (c) => {
      const ex = await loadExam(c, p, examId, "radiology.images.view");
      const st = (await c.query("select study_instance_uid from study_refs where exam_id=$1 and reconciliation='MATCHED'", [examId])).rows[0];
      if (!st) throw new DomainError("NO_STUDY", "no reconciled study for this examination");
      // n: a per-issue nonce, so every launch is its own viewing session (two launches in the same millisecond used to yield the same token, and so one view audit)
      const body = Buffer.from(JSON.stringify({ o: p.orgId, u: p.userId, s: st.study_instance_uid, exp: Date.parse(d.now()) + 300_000, n: randomUUID() })).toString("base64url");
      await audit(c, p.orgId, p.userId, "IMAGE_ACCESS_ISSUED", "exam", ex.id);
      return { token: `${body}.${createHmac("sha256", d.imageSecret).update(body).digest("base64url")}`, expiresInSeconds: 300 };
    });
  }
  /** Called by the viewer proxy for each request: token must be intact, unexpired, for this study, issued to this user. */
  function checkImageAccess(token: string, studyInstanceUid: string, userId: string): boolean {
    const [body, mac] = token.split("."); if (!body || !mac) return false;
    const exp = createHmac("sha256", d.imageSecret).update(body).digest("base64url");
    if (exp.length !== mac.length || !timingSafeEqual(Buffer.from(exp), Buffer.from(mac))) return false;
    const c = JSON.parse(Buffer.from(body, "base64url").toString()) as { s: string; u: string; exp: number };
    return c.s === studyInstanceUid && c.u === userId && c.exp > Date.parse(d.now());
  }

  async function worklist(p: Principal, kind: "TECHNICIAN" | "RADIOLOGIST") {
    requirePermission(p, kind === "TECHNICIAN" ? "radiology.acquire" : "radiology.report");
    return db.tenant(p.orgId, async (c) => {
      const dep = p.departmentIds === "*" ? null : p.departmentIds;
      if (kind === "TECHNICIAN") {
        // pre-exam steps (identity at the machine, safety screening, placing on the booked machine) are part of the technician's list, with the questions to ask
        // states that need the technician, including the ones a person must act on (INCOMPLETE: repeat, TRANSFER_FAILED: retry, STUDY_HOLD: reconcile); patient name
        // and booked time so the technician identifies the right person at the machine
        const rows = (await c.query(`select e.id, e.accession, e.modality, e.state, e.identity_confirmed, (select q.equipment_id from equipment_slots q where q.booking_id=e.booking_id and q.active) as booked_equipment_id,
          pt.full_name as patient_name, b.starts_at
          from exams e left join patients pt on pt.org_id=e.org_id and pt.patient_key=e.patient_key left join bookings b on b.id=e.booking_id
          where e.state in ('AWAITING_SCREENING','IDENTITY_HOLD','SCREENING_HOLD','SCREENED','SCHEDULED_ON_EQUIPMENT','IN_PROGRESS','ACQUIRED','IMAGES_RECEIVED','INCOMPLETE','TRANSFER_FAILED','STUDY_HOLD') and ($1::text[] is null or e.department_id = any($1)) order by coalesce(b.starts_at, e.created_at)`, [dep])).rows;
        return rows.map((r) => (["AWAITING_SCREENING", "SCREENING_HOLD"].includes(r.state) ? { ...r, required_questions: REQUIRED_QUESTIONS(r.modality as ModalityId) } : r));
      }
      return (await c.query("select r.id report_id, e.accession, e.modality, v.state from reports r join exams e on e.id=r.exam_id join report_versions v on v.report_id=r.id and v.version_no=r.current_version where r.assignee=$2 and v.state in ('DRAFT','IN_REVIEW','SIGNED') and ($1::text[] is null or e.department_id = any($1))", [dep, p.userId])).rows;
    });
  }

  return {
    issueDigitalReferral, verifyPublic, claim, receivePaper, confirmPaper, cancelDigitalReferral, amendDigitalReferral,
    createBooking, bookingEvent, reschedule, reportBreakdown, createExam, confirmIdentity, screen, scheduleOnEquipment, startExam, completeAcquisition, repeatExam,
    ingestStudy, retryTransfer, manualUpload, qualityControl, assignReport, saveReportDraft, confirmAi, submitReportForReview, signReport: signReportApi,
    releaseReport: releaseReportApi, amendReport: amendReportApi, getReport, patientReports, raiseCritical, acknowledgeCritical: acknowledgeCriticalApi, escalationTick,
    pay: payApi, refund, financeSummary, daySchedule, issueImageAccess, checkImageAccess, worklist,
  };
}
