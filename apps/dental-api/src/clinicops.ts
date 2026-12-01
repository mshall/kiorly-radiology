import { assignChair, decideCycle, draftWorkOrder, imagingAvailableFor, packPack, planDentalListings, recallAfterBiFailure, recordDisinfection, toRadiologyReferral, usePack, validateImagingRequest, workOrderEvent, workOrderOverview, DICOM_MODALITY } from "@kiorly/dental-domain";
import type { Chair, ChairBooking, DentalImagingRequest, DentalModality, DentalWorkOrder, Equipment, EquipmentKind, InstrumentPack, SterilizerCycle, WorkOrderItem } from "@kiorly/dental-domain";
import { DomainError, marketplaceDecision } from "@kiorly/vertical-framework";
import type { WorkOrderEvent } from "@kiorly/vertical-framework";
import { dentalManifest } from "@kiorly/dental-domain";
import { emit } from "./outbox.ts";
import { arr, bad, checkRev, ident, isoDate, notFound, num, obj, oneOf, patientDob, row, str } from "./core.ts";
import type { Ctx, Deps, Op, Rec } from "./core.ts";
import { studiesFor } from "./plans.ts";

const EQUIPMENT_KINDS: readonly EquipmentKind[] = ["AUTOCLAVE", "XRAY_INTRAORAL", "OPG", "CBCT", "INTRAORAL_SCANNER", "COMPRESSOR", "SUCTION", "CURING_LIGHT", "HANDPIECE", "APEX_LOCATOR"];
const STATUS = ["ACTIVE", "MAINTENANCE", "OUT_OF_SERVICE"] as const;
const MODALITIES: readonly DentalModality[] = ["PERIAPICAL", "BITEWING", "OCCLUSAL", "PANORAMIC", "CEPHALOMETRIC", "CBCT", "INTRAORAL_PHOTO"];

export function clinicOpsApi(d: Deps, op: Op) {
  // ---------------------------------------------------------------- dental laboratory work orders (flag dental.lab_work_orders)
  const woView = (r: Rec) => ({ id: r.id, rev: r.rv, workOrder: r.work_order as DentalWorkOrder });
  const woSave = async (x: Ctx, id: string, w: DentalWorkOrder) => { await x.c.query("update work_orders set work_order=$3, state=$4, rv=rv+1, applied_keys=applied_keys || $5::jsonb where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(w), w.lifecycle.state, JSON.stringify([x.key])]); return woView(await row(x.c, "work_orders", x.orgId, id)); };
  const WO = { perm: ["dental.lab.manage"], write: true, flag: "dental.lab_work_orders", entity: "work-order" };

  const woDraft = op({ name: "draft-work-order", ...WO }, async (x, i: Rec) => {
    const id = ident(i.workOrderId, "workOrderId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    const v = obj(i.vendor, "vendor"); const imp = obj(i.impression, "impression");
    const dueAt = i.dueAt ? isoDate(i.dueAt, "dueAt") : new Date(Date.parse(x.now) + (await x.cfg()).defaultLabTurnaroundDays * 86_400_000).toISOString();
    const w = draftWorkOrder({
      id, patientRef, planItemIds: arr<string>(i.planItemIds ?? [], "planItemIds").map((n) => ident(n, "planItemIds")), ...(i.planId ? { planId: ident(i.planId, "planId") } : {}),
      vendor: { kind: oneOf(v.kind, "vendor.kind", ["IN_HOUSE", "EXTERNAL"]), vendorId: ident(v.vendorId, "vendor.vendorId") },
      impression: { kind: oneOf(imp.kind, "impression.kind", ["PHYSICAL", "DIGITAL_SCAN"]), ...(imp.fileRef ? { fileRef: ident(imp.fileRef, "fileRef") } : {}) }, dueAt, items: arr<WorkOrderItem>(i.items, "items"),
    });
    await x.c.query("insert into work_orders(org_id,id,patient_ref,state,work_order,applied_keys) values($1,$2,$3,$4,$5,$6)", [x.orgId, id, patientRef, w.lifecycle.state, JSON.stringify(w), JSON.stringify([x.key])]);
    return woView(await row(x.c, "work_orders", x.orgId, id));
  });
  const woDisinfect = op({ name: "disinfect-impression", ...WO }, async (x, i: Rec) => {
    const id = ident(i.workOrderId, "workOrderId"); const r = await row(x.c, "work_orders", x.orgId, id, true); checkRev(r, i.expectedRev);
    return woSave(x, id, recordDisinfection(r.work_order, { by: x.p.userId, at: x.now, agent: str(i.agent, "agent", 120) }));
  });
  const woEvent = op({ name: "work-order-event", ...WO }, async (x, i: Rec) => {
    const id = ident(i.workOrderId, "workOrderId"); const r = await row(x.c, "work_orders", x.orgId, id, true); checkRev(r, i.expectedRev);
    const w = workOrderEvent(r.work_order, str(i.event, "event", 30) as WorkOrderEvent, { key: x.key, actor: x.p.userId, at: x.now, ...(i.note ? { note: str(i.note, "note", 300) } : {}) });
    const out = await woSave(x, id, w);
    await emit(x.c, x.orgId, "DentalWorkOrderStateChanged", { workOrderId: id, vendorId: w.vendor.vendorId, state: w.lifecycle.state, at: x.now }, `DentalWorkOrderStateChanged:${id}:${x.key}`, x.now);
    return out;
  });
  const woGet = op({ name: "get-work-order", perm: ["dental.view", "dental.lab.manage"] }, async (x, i: { workOrderId: string }) => woView(await row(x.c, "work_orders", x.orgId, i.workOrderId)));
  const woOverview = op({ name: "work-order-overview", perm: ["dental.view", "dental.lab.manage"] }, async (x, i: { workOrderId: string }) => workOrderOverview((await row(x.c, "work_orders", x.orgId, i.workOrderId)).work_order, x.now));
  const woList = op({ name: "list-work-orders", perm: ["dental.view", "dental.lab.manage"] }, async (x) => ({ workOrders: (await x.c.query("select work_order from work_orders where org_id=$1 order by created_at", [x.orgId])).rows.map((r) => workOrderOverview(r.work_order, x.now)) }));

  // ---------------------------------------------------------------- sterilization (safety control: no flag can switch it off)
  const STER = { perm: ["dental.sterilization.manage"], write: true, entity: "sterilizer-cycle" };
  const cycleView = (r: Rec) => ({ id: r.id, cycle: r.cycle as SterilizerCycle, decision: r.decision, status: r.recalled ? "RECALLED" : r.decision, reasons: r.reasons, recalled: r.recalled });

  /** BI failure: recall every pack from the affected cycles on that sterilizer, block their later use, and raise the event (ids and counts only). */
  async function raiseRecall(x: Ctx, failed: SterilizerCycle) {
    const cycles = (await x.c.query("select cycle from sterilizer_cycles where org_id=$1 and sterilizer_id=$2", [x.orgId, failed.sterilizerId])).rows.map((r) => r.cycle as SterilizerCycle);
    const packs = (await x.c.query("select pack from instrument_packs where org_id=$1", [x.orgId])).rows.map((r) => r.pack as InstrumentPack);
    const rec = recallAfterBiFailure(failed, cycles, packs);
    await x.c.query("update sterilizer_cycles set recalled=true where org_id=$1 and id = any($2::text[])", [x.orgId, rec.affectedCycles]);
    await x.c.query("update sterilizer_cycles set recall=$3 where org_id=$1 and id=$2", [x.orgId, failed.id, JSON.stringify(rec)]);
    await emit(x.c, x.orgId, "DentalSterilizationRecallRaised", { cycleId: failed.id, sterilizerId: failed.sterilizerId, affectedCycles: rec.affectedCycles, exposedVisitCount: rec.exposedVisits.length, at: x.now }, `DentalSterilizationRecallRaised:${failed.id}`, x.now);
  }
  const cycleRecord = op({ name: "record-sterilizer-cycle", ...STER }, async (x, i: Rec) => {
    const m = obj(i.measured, "measured");
    const c: SterilizerCycle = {
      id: ident(i.cycleId, "cycleId"), sterilizerId: ident(i.sterilizerId, "sterilizerId"), cycleNumber: num(i.cycleNumber, "cycleNumber"), program: str(i.program, "program", 60),
      startedAt: isoDate(i.startedAt ?? x.now, "startedAt"), operatorId: x.p.userId,
      measured: { temperatureC: num(m.temperatureC, "temperatureC"), holdMinutes: num(m.holdMinutes, "holdMinutes"), ...(m.pressureKpa !== undefined ? { pressureKpa: num(m.pressureKpa, "pressureKpa") } : {}) },
      chemicalIndicator: oneOf(i.chemicalIndicator, "chemicalIndicator", ["PASS", "FAIL", "NOT_USED"]), biologicalIndicator: oneOf(i.biologicalIndicator, "biologicalIndicator", ["NOT_TESTED", "PENDING", "PASS", "FAIL"]),
      ...(i.bowieDick ? { bowieDick: oneOf<"PASS" | "FAIL">(i.bowieDick, "bowieDick", ["PASS", "FAIL"]) } : {}),
    };
    if (!Number.isInteger(c.cycleNumber) || c.cycleNumber < 1) throw bad("cycleNumber must be a positive whole number");
    const dec = decideCycle(c, (await x.cfg()).sterilization);
    await x.c.query("insert into sterilizer_cycles(org_id,id,sterilizer_id,cycle_number,cycle,decision,reasons) values($1,$2,$3,$4,$5,$6,$7)", [x.orgId, c.id, c.sterilizerId, c.cycleNumber, JSON.stringify(c), dec.decision, JSON.stringify(dec.reasons)]);
    if (c.biologicalIndicator === "FAIL") await raiseRecall(x, c);
    return cycleView(await row(x.c, "sterilizer_cycles", x.orgId, c.id));
  });
  const biResult = op({ name: "record-bi-result", ...STER }, async (x, i: Rec) => {
    const id = ident(i.cycleId, "cycleId"); const r = await row(x.c, "sterilizer_cycles", x.orgId, id, true);
    const cur = r.cycle as SterilizerCycle;
    if (cur.biologicalIndicator !== "PENDING" && cur.biologicalIndicator !== "NOT_TESTED") throw new DomainError("BI_ALREADY_RECORDED", "the biological indicator result is already recorded");
    const c: SterilizerCycle = { ...cur, biologicalIndicator: oneOf(i.result, "result", ["PASS", "FAIL"]) };
    const dec = decideCycle(c, (await x.cfg()).sterilization);
    await x.c.query("update sterilizer_cycles set cycle=$3, decision=$4, reasons=$5 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(c), dec.decision, JSON.stringify(dec.reasons)]);
    if (c.biologicalIndicator === "FAIL") await raiseRecall(x, c);
    return cycleView(await row(x.c, "sterilizer_cycles", x.orgId, id));
  });
  const cycleGet = op({ name: "get-sterilizer-cycle", perm: ["dental.view", "dental.sterilization.manage"] }, async (x, i: { cycleId: string }) => cycleView(await row(x.c, "sterilizer_cycles", x.orgId, i.cycleId)));
  /** Live recall listing: which packs were recalled and which patient visits were exposed (clinical lead follow-up). */
  const recallGet = op({ name: "get-recall", perm: ["dental.sterilization.manage"] }, async (x, i: { cycleId: string }) => {
    const failed = (await row(x.c, "sterilizer_cycles", x.orgId, i.cycleId)).cycle as SterilizerCycle;
    const cycles = (await x.c.query("select cycle from sterilizer_cycles where org_id=$1 and sterilizer_id=$2", [x.orgId, failed.sterilizerId])).rows.map((r) => r.cycle as SterilizerCycle);
    const packs = (await x.c.query("select pack from instrument_packs where org_id=$1", [x.orgId])).rows.map((r) => r.pack as InstrumentPack);
    return recallAfterBiFailure(failed, cycles, packs);
  });
  const packCreate = op({ name: "create-pack", ...STER, entity: "pack" }, async (x, i: Rec) => {
    const id = ident(i.packId, "packId"); const cyc = (await row(x.c, "sterilizer_cycles", x.orgId, ident(i.cycleId, "cycleId"))).cycle as SterilizerCycle;
    const policy = (await x.cfg()).sterilization;
    if (!policy) throw new DomainError("NO_POLICY_CONFIGURED", "no infection-control policy is configured: nothing can be packed for release");
    const p = packPack({ id, label: str(i.label, "label", 120), cycle: cyc, packedAt: x.now, policy });
    await x.c.query("insert into instrument_packs(org_id,id,cycle_id,pack) values($1,$2,$3,$4)", [x.orgId, id, cyc.id, JSON.stringify(p)]);
    return { id, pack: p };
  });
  const packUse = op({ name: "use-pack", perm: ["dental.assist", "dental.sterilization.manage"], write: true, entity: "pack" }, async (x, i: Rec) => {
    const id = ident(i.packId, "packId"); const pr = await row(x.c, "instrument_packs", x.orgId, id, true);
    const cr = await row(x.c, "sterilizer_cycles", x.orgId, pr.cycle_id);
    if (cr.recalled) throw new DomainError("PACK_RECALLED", "this pack's cycle is under biological-indicator recall");
    const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    const used = usePack(pr.pack, cr.cycle, (await x.cfg()).sterilization, { visitRef: ident(i.visitRef, "visitRef"), patientRef, at: x.now, by: x.p.userId });
    await x.c.query("update instrument_packs set pack=$3 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(used)]);
    return { id, pack: used };
  });
  const packGet = op({ name: "get-pack", perm: ["dental.view", "dental.sterilization.manage"] }, async (x, i: { packId: string }) => ({ id: i.packId, pack: (await row(x.c, "instrument_packs", x.orgId, i.packId)).pack as InstrumentPack }));

  // ---------------------------------------------------------------- chairs, bookings with turnover, equipment
  const chairCreate = op({ name: "create-chair", perm: ["dental.admin"], write: true, entity: "chair" }, async (x, i: Rec) => {
    const id = ident(i.chairId, "chairId");
    await x.c.query("insert into chairs(org_id,id,branch_id,label,status,capabilities) values($1,$2,$3,$4,$5,$6)", [x.orgId, id, ident(i.branchId, "branchId"), str(i.label, "label", 80), oneOf(i.status ?? "ACTIVE", "status", STATUS), JSON.stringify(arr(i.capabilities ?? [], "capabilities"))]);
    return { id };
  });
  const bookingsOf = async (x: Ctx, chairId: string): Promise<ChairBooking[]> =>
    (await x.c.query("select id, chair_id, starts_at, ends_at from chair_bookings where org_id=$1 and chair_id=$2 and active", [x.orgId, chairId])).rows.map((r) => ({ chairId: r.chair_id, appointmentRef: r.id, start: (r.starts_at as Date).toISOString(), end: (r.ends_at as Date).toISOString() }));
  const chairBook = op({ name: "book-chair", perm: ["dental.assist", "dental.admin", "dental.plan"], write: true, entity: "chair-booking" }, async (x, i: Rec) => {
    const id = ident(i.appointmentRef, "appointmentRef"); const ch = await row(x.c, "chairs", x.orgId, ident(i.chairId, "chairId"));
    const turnover = (await x.cfg()).chairTurnoverMinutes;
    const next: ChairBooking = { chairId: ch.id, appointmentRef: id, start: isoDate(i.start, "start"), end: isoDate(i.end, "end") };
    const chair: Chair = { id: ch.id, branchId: ch.branch_id, label: ch.label, status: ch.status, capabilities: ch.capabilities };
    await x.c.query("select pg_advisory_xact_lock(hashtext($1))", [`chair:${x.orgId}:${ch.id}`]); // serialise one chair: overlapping inserts would otherwise deadlock inside the exclusion constraint
    assignChair(chair, await bookingsOf(x, ch.id), next, turnover);
    const tail = new Date(Date.parse(next.end) + turnover * 60_000).toISOString();
    // The exclusion constraint is the real guarantee under concurrency: the check above only gives the early, friendly refusal.
    await x.c.query("insert into chair_bookings(org_id,id,chair_id,starts_at,ends_at,turnover_minutes,during) values($1,$2,$3,$4,$5,$6,tstzrange($4::timestamptz,$7::timestamptz,'[)'))", [x.orgId, id, ch.id, next.start, next.end, turnover, tail]);
    return { id, chairId: ch.id, start: next.start, end: next.end, turnoverMinutes: turnover };
  });
  const chairBookingCancel = op({ name: "cancel-chair-booking", perm: ["dental.assist", "dental.admin", "dental.plan"], write: true, entity: "chair-booking" }, async (x, i: Rec) => {
    const r = await x.c.query("update chair_bookings set active=false where org_id=$1 and id=$2 returning id", [x.orgId, ident(i.appointmentRef, "appointmentRef")]);
    if (!r.rowCount) throw notFound("chair booking");
    return { id: r.rows[0].id, active: false };
  });
  const chairBookings = op({ name: "list-chair-bookings", perm: ["dental.view", "dental.assist"] }, async (x, i: { chairId: string }) => ({ bookings: await bookingsOf(x, i.chairId) }));

  const eqCreate = op({ name: "create-equipment", perm: ["dental.admin"], write: true, entity: "equipment" }, async (x, i: Rec) => {
    const id = ident(i.equipmentId, "equipmentId");
    await x.c.query("insert into equipment(org_id,id,branch_id,kind,serial,status,next_service_due,radiation_licence_ref) values($1,$2,$3,$4,$5,$6,$7,$8)",
      [x.orgId, id, ident(i.branchId, "branchId"), oneOf(i.kind, "kind", EQUIPMENT_KINDS), str(i.serial, "serial", 80), oneOf(i.status ?? "ACTIVE", "status", STATUS), i.nextServiceDue ? isoDate(i.nextServiceDue, "nextServiceDue") : null, i.radiationLicenceRef ? str(i.radiationLicenceRef, "radiationLicenceRef", 80) : null]);
    return { id };
  });
  const eqStatus = op({ name: "set-equipment-status", perm: ["dental.admin"], write: true, entity: "equipment" }, async (x, i: Rec) => {
    const r = await x.c.query("update equipment set status=$3 where org_id=$1 and id=$2 returning id", [x.orgId, ident(i.equipmentId, "equipmentId"), oneOf(i.status, "status", STATUS)]);
    if (!r.rowCount) throw notFound("equipment");
    return { id: r.rows[0].id, status: i.status };
  });
  const eqList = op({ name: "list-equipment", perm: ["dental.view", "dental.admin"] }, async (x) => ({ equipment: (await x.c.query("select id, branch_id, kind, serial, status, next_service_due, radiation_licence_ref from equipment where org_id=$1 order by id", [x.orgId])).rows }));
  const deviceOf = (r: Rec): Equipment => ({ id: r.id, branchId: r.branch_id, kind: r.kind, serial: r.serial, status: r.status, ...(r.next_service_due ? { nextServiceDue: (r.next_service_due as Date).toISOString() } : {}), ...(r.radiation_licence_ref ? { radiationLicenceRef: r.radiation_licence_ref } : {}) });

  // ---------------------------------------------------------------- imaging (flag dental.imaging; radiology engine behind ImagingPort)
  const IMG = { perm: ["dental.imaging.request"], write: true, flag: "dental.imaging", entity: "imaging-request" };
  const imgView = (r: Rec) => ({ id: r.id, state: r.state, route: r.route, referralRef: r.referral_ref, attempts: r.attempts, lastError: r.last_error, request: r.request as DentalImagingRequest });
  /** The port call never rolls the request back: if the radiology engine is down the request is kept as PENDING_REFERRAL and can be retried. */
  async function callPort(x: Ctx, id: string, req: DentalImagingRequest): Promise<void> {
    const ref = toRadiologyReferral(req);
    try {
      const out = await Promise.race([d.imaging.requestReferral({ idempotencyKey: `imaging:${x.orgId}:${id}`, referralId: ref.referralId, patientRef: ref.patientRef, modalityCode: ref.modalityCode, bodyPart: ref.bodyPart, teethFdi: ref.teethFdi, clinicalIndication: ref.clinicalIndication }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("imaging port timeout")), 5000).unref())]);
      await x.c.query("update imaging_requests set state='REFERRED', referral_ref=$3, last_error=null, attempts=attempts+1 where org_id=$1 and id=$2", [x.orgId, id, out.referralRef]);
    } catch (e) {
      await x.c.query("update imaging_requests set state='PENDING_REFERRAL', last_error=$3, attempts=attempts+1 where org_id=$1 and id=$2", [x.orgId, id, String((e as Error).message).slice(0, 200)]);
    }
  }
  const imgRequest = op({ name: "request-imaging", ...IMG }, async (x, i: Rec) => {
    const id = ident(i.requestId, "requestId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    const ov = i.pregnancyOverride ? obj(i.pregnancyOverride, "pregnancyOverride") : undefined;
    const req: DentalImagingRequest = {
      id, patientRef, modality: oneOf(i.modality, "modality", MODALITIES), teeth: arr<number>(i.teeth ?? [], "teeth").map((n) => num(n, "teeth")), justification: typeof i.justification === "string" ? i.justification : "",
      requestedBy: x.p.userId, route: oneOf(i.route, "route", ["IN_CLINIC", "RADIOLOGY_REFERRAL"]), pregnancy: oneOf(i.pregnancy ?? "NOT_APPLICABLE", "pregnancy", ["NOT_APPLICABLE", "NOT_PREGNANT", "PREGNANT", "UNKNOWN"]),
      ...(ov ? { pregnancyOverride: { by: x.p.userId, reason: str(ov.reason, "pregnancyOverride.reason", 300) } } : {}), ...(i.deviceId ? { deviceId: ident(i.deviceId, "deviceId") } : {}),
    };
    const dev = req.deviceId ? (await x.c.query("select * from equipment where org_id=$1 and id=$2", [x.orgId, req.deviceId])).rows[0] as Rec | undefined : undefined;
    const issues = validateImagingRequest(req, dev ? deviceOf(dev) : undefined, x.now);
    if (issues.length) throw new DomainError("IMAGING_INVALID", issues.join("; "));
    await x.c.query("insert into imaging_requests(org_id,id,patient_ref,route,state,request) values($1,$2,$3,$4,$5,$6)", [x.orgId, id, patientRef, req.route, "REQUESTED", JSON.stringify(req)]);
    await emit(x.c, x.orgId, "DentalImagingRequested", { requestId: id, patientRef, modalityCode: DICOM_MODALITY[req.modality], route: req.route, at: x.now }, `DentalImagingRequested:${id}`, x.now);
    if (req.route === "RADIOLOGY_REFERRAL") await callPort(x, id, req);
    return imgView(await row(x.c, "imaging_requests", x.orgId, id));
  });
  const imgRetry = op({ name: "retry-imaging", ...IMG }, async (x, i: Rec) => {
    const id = ident(i.requestId, "requestId"); const r = await row(x.c, "imaging_requests", x.orgId, id, true);
    if (r.state === "PENDING_REFERRAL") await callPort(x, id, r.request);
    return imgView(await row(x.c, "imaging_requests", x.orgId, id));
  });
  const imgGet = op({ name: "get-imaging-request", perm: ["dental.view", "dental.imaging.request"] }, async (x, i: { requestId: string }) => imgView(await row(x.c, "imaging_requests", x.orgId, i.requestId)));
  const studyLink = op({ name: "link-study", ...IMG, entity: "imaging-study" }, async (x, i: Rec) => {
    const uid = str(i.studyInstanceUid, "studyInstanceUid", 128); if (!/^[0-9.]{1,64}$/.test(uid)) throw bad("studyInstanceUid must be a DICOM UID");
    const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    await x.c.query("insert into imaging_studies(org_id,study_uid,patient_ref,modality,taken_at,teeth,accession) values($1,$2,$3,$4,$5,$6,$7)", [x.orgId, uid, patientRef, oneOf(i.modality, "modality", MODALITIES), isoDate(i.takenAt, "takenAt"), JSON.stringify(arr<number>(i.teeth ?? [], "teeth").map((n) => num(n, "teeth"))), i.accession ? ident(i.accession, "accession") : null]);
    return { id: uid };
  });
  const imgAvailability = op({ name: "imaging-availability", perm: ["dental.view", "dental.imaging.request"] }, async (x, i: { patientRef: string; tooth?: number }) => ({
    modalities: imagingAvailableFor(await studiesFor(x, i.patientRef), (await x.cfg()).imagingMaxAgeDays, x.now, i.tooth),
    studies: await studiesFor(x, i.patientRef),
  }));

  // ---------------------------------------------------------------- Kiorex marketplace listing plan (flag dental.marketplace + connectivity)
  const listingPlan = op({ name: "plan-marketplace-listings", perm: ["dental.admin"], write: true, flag: "dental.marketplace", entity: "marketplace-plan" }, async (x, i: Rec) => {
    const sw = !!x.org.marketplace_enabled;
    const dec = marketplaceDecision(dentalManifest, { structure: x.org.structure, kiorex: x.org.kiorex, country: x.org.country, grantedEntitlements: [], enabledFlags: [...x.flags], marketplaceSwitches: { organization: sw, branch: sw, department: sw, service: sw }, kiorexReachable: d.kiorexReachable() });
    if (!dec.acceptNew) throw new DomainError("MARKETPLACE_CLOSED", `marketplace publishing is closed: ${dec.reasons.join(", ")}`);
    return { id: `listing-plan:${x.key}`, ops: planDentalListings(arr(i.existing ?? [], "existing"), arr(i.providers, "providers")) };
  });

  return { woDraft, woDisinfect, woEvent, woGet, woOverview, woList, cycleRecord, biResult, cycleGet, recallGet, packCreate, packUse, packGet, chairCreate, chairBook, chairBookingCancel, chairBookings, eqCreate, eqStatus, eqList, imgRequest, imgRetry, imgGet, studyLink, imgAvailability, listingPlan };
}
