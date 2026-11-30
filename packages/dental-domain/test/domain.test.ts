import test from "node:test";
import assert from "node:assert/strict";
import { verifySeal, checkMachine } from "@kiorly/vertical-framework";
import {
  toothInfo, dentitionTeeth, fdiToUniversal, universalToFdi, fdiToPalmer, palmerToFdi, palmerDisplay, parseTooth, formatTooth, validSurfaces, successorOf, hasFurcation, archIndex,
  startExam, chartTooth, signExam, amendExam, compareExams, validateOdontogram, fromLegacyClinicStatus,
  startPerioChart, recordPerioTooth, signPerio, summarisePerio, comparePerio,
  draftPlan, planEvent, acceptPlan, canStartItem, completeSession, recordItemConsent, itemPaymentEvent, itemInsuranceEvent, estimatePlan, planStatus, setItemStatus,
  planMachine, paymentMachine, insuranceMachine, PLAN_STATES, PAYMENT_STATES, INSURANCE_STATES, PROCEDURES,
  draftWorkOrder, recordDisinfection, workOrderEvent, workOrderOverview, DENTAL_WORK_ORDER_KIND,
  decideCycle, packPack, usePack, recallAfterBiFailure,
  chairConflicts, assignChair, equipmentUsable,
  validateImagingRequest, toRadiologyReferral, imagingAvailableFor,
  validateEndo, planImplant, placeImplant, implantEvent, sitesWithLot, implantSiteMachine, IMPLANT_STAGES, openOrthoCase, orthoEvent, advanceAligner, orthoCaseMachine, ORTHO_STATES,
  validatePediatricVisit, isMinor, validateSurgery,
  planDentalListings, toothName, toothLabel, toArabicDigits, formatEgp, SURFACE_NAMES, CONDITION_NAMES, SPECIALTY_NAMES, SPECIALTIES, SPECIALTY_WORKFLOWS,
  resolveDentalConfig, validateDentalConfig, DENTAL_CONFIG_DEFAULTS, DENTAL_EVENTS, DENTAL_PORTS, dentalManifest,
} from "../src/index.ts";
import type { DentalExam, SterilizerCycle, SterilizationPolicy, Equipment, PerioTooth } from "../src/index.ts";

const T = "2027-01-10T08:00:00.000Z";
let n = 0; const o = (extra: object = {}) => ({ key: `k${n++}`, actor: "dr-1", at: T, ...extra });

// ---------------- numbering ----------------
test("FDI, Universal and Palmer round-trip for all 52 teeth; anchors are correct", () => {
  for (const fdi of dentitionTeeth("MIXED")) {
    assert.equal(universalToFdi(fdiToUniversal(fdi)), fdi);
    assert.equal(palmerToFdi(fdiToPalmer(fdi)), fdi);
    for (const nb of ["FDI", "UNIVERSAL", "PALMER"] as const) assert.equal(parseTooth(formatTooth(fdi, nb), nb), fdi);
  }
  assert.deepEqual([18, 11, 21, 28, 38, 31, 41, 48].map(fdiToUniversal), ["1", "8", "9", "16", "17", "24", "25", "32"]);
  assert.deepEqual([55, 51, 61, 65, 75, 71, 81, 85].map(fdiToUniversal), ["A", "E", "F", "J", "K", "O", "P", "T"]);
  assert.equal(fdiToPalmer(16), "UR6"); assert.equal(fdiToPalmer(64), "ULD"); assert.equal(palmerDisplay(46), "6⏋"); assert.equal(palmerDisplay(36), "⎾6");
  assert.equal(dentitionTeeth("PERMANENT").length, 32); assert.equal(dentitionTeeth("PRIMARY").length, 20); assert.equal(dentitionTeeth("MIXED").length, 52);
  for (const bad of [10, 19, 56, 90, 9, 0]) assert.throws(() => toothInfo(bad), /not an FDI/);
  assert.throws(() => parseTooth("33", "UNIVERSAL"), /out of range/); assert.throws(() => parseTooth("UR9", "PALMER"), /Palmer/); assert.throws(() => parseTooth("1", "FDI"), /FDI/);
});

test("tooth types, surfaces, furcation, successors and arch order", () => {
  assert.equal(toothInfo(13).type, "CANINE"); assert.equal(toothInfo(15).type, "PREMOLAR"); assert.equal(toothInfo(54).type, "MOLAR");
  assert.deepEqual(validSurfaces(11), ["M", "D", "B", "P", "I"]); assert.deepEqual(validSurfaces(46), ["M", "D", "B", "L", "O"]);
  assert.ok(hasFurcation(16) && hasFurcation(14) && !hasFurcation(44) && !hasFurcation(11) && hasFurcation(75));
  assert.equal(successorOf(55), 15); assert.equal(successorOf(84), 44); assert.throws(() => successorOf(16), /permanent/);
  assert.deepEqual([18, 11, 21, 28].map(archIndex), [0, 7, 8, 15]); assert.deepEqual([48, 41, 31, 38].map(archIndex), [0, 7, 8, 15]);
});

// ---------------- odontogram ----------------
const signedExam = (findings: [number, Parameters<typeof chartTooth>[2]][], dentition: "PERMANENT" | "PRIMARY" | "MIXED" = "PERMANENT", previous?: DentalExam) => {
  let e = startExam({ examId: "ex1", patientRef: "p1", dentition, dentistId: "dr-1", at: T, ...(previous ? { previous } : {}) });
  for (const [t, f] of findings) e = chartTooth(e, t, f);
  return signExam(e, "dr-1", T);
};

test("odontogram rules: surfaces must exist, materials required, absent teeth exclusive, pontic and implant combinations", () => {
  let e = startExam({ examId: "ex", patientRef: "p1", dentition: "PERMANENT", dentistId: "dr-1", at: T });
  e = chartTooth(e, 16, [{ condition: "CARIES", surfaces: ["O", "M"] }, { condition: "RESTORATION", surfaces: ["D"], material: "COMPOSITE" }]);
  const bad: [number, any][] = [
    [11, [{ condition: "CARIES", surfaces: ["O"] }]], [46, [{ condition: "CARIES", surfaces: ["P"] }]], [16, [{ condition: "CARIES" }]],
    [16, [{ condition: "RESTORATION", surfaces: ["O"] }]], [16, [{ condition: "CROWN", surfaces: ["O"], material: "ZIRCONIA" }]],
    [16, [{ condition: "MISSING" }, { condition: "CARIES", surfaces: ["O"] }]], [16, [{ condition: "PONTIC" }]], [11, [{ condition: "SEALANT", surfaces: ["B"] }]],
    [16, [{ condition: "MISSING" }, { condition: "IMPACTED" }]], [55, [{ condition: "CARIES", surfaces: ["O"] }]], [16, [{ condition: "IMPLANT" }, { condition: "CARIES", surfaces: ["O"] }]],
    [16, [{ condition: "CARIES", surfaces: ["O", "O"] }]],
  ];
  for (const [t, f] of bad) assert.throws(() => chartTooth(e, t, f), /CHART_INVALID|.+/, JSON.stringify(f));
  for (const [t, f] of bad) assert.ok(validateOdontogram("PERMANENT", { [String(t)]: f }).length > 0, `${t} ${JSON.stringify(f)} should be invalid`);
  e = chartTooth(e, 26, [{ condition: "MISSING" }, { condition: "PONTIC" }]);
  e = chartTooth(e, 36, [{ condition: "IMPLANT" }, { condition: "CROWN", material: "ZIRCONIA" }]);
  const s = signExam(e, "dr-1", T);
  assert.ok(verifySeal(s.snapshot));
  assert.throws(() => chartTooth(s, 11, []), /cannot be edited/);
});

test("mixed dentition: primary and erupted successor cannot both be present; dentition change keeps only valid teeth", () => {
  assert.ok(validateOdontogram("MIXED", { "55": [{ condition: "CARIES", surfaces: ["O"] }], "15": [{ condition: "SEALANT", surfaces: ["O"] }] }).some((m) => /successor/.test(m)));
  assert.deepEqual(validateOdontogram("MIXED", { "55": [{ condition: "CARIES", surfaces: ["O"] }], "15": [{ condition: "UNERUPTED" }], "16": [{ condition: "SEALANT", surfaces: ["O"] }] }), []);
  const prim = signedExam([[55, [{ condition: "CARIES", surfaces: ["O"] }]]], "PRIMARY");
  const mixed = startExam({ examId: "x", patientRef: "p1", dentition: "MIXED", dentistId: "dr-1", at: T, previous: prim });
  assert.equal(mixed.snapshot.version, 2); assert.ok(mixed.snapshot.findings["55"]);
  const perm = startExam({ examId: "x", patientRef: "p1", dentition: "PERMANENT", dentistId: "dr-1", at: T, previous: signExam(mixed, "dr-1", T) });
  assert.equal(perm.snapshot.findings["55"], undefined, "primary teeth dropped on permanent dentition");
});

test("versioned snapshots and comparison: new caries, resolved caries, newly missing teeth; amendment keeps history", () => {
  const v1 = signedExam([[16, [{ condition: "CARIES", surfaces: ["O", "M"] }]], [36, [{ condition: "CARIES", surfaces: ["O"] }]]]);
  let e2 = startExam({ examId: "ex1", patientRef: "p1", dentition: "PERMANENT", dentistId: "dr-1", at: T, previous: v1 });
  e2 = chartTooth(e2, 16, [{ condition: "RESTORATION", surfaces: ["O", "M"], material: "COMPOSITE" }]);
  e2 = chartTooth(e2, 36, [{ condition: "MISSING" }]);
  e2 = chartTooth(e2, 46, [{ condition: "CARIES", surfaces: ["B"] }]);
  const v2 = signExam(e2, "dr-1", T);
  const c = compareExams(v1, v2);
  assert.deepEqual(c.changedTeeth, [16, 36, 46]); assert.deepEqual(c.newlyMissing, [36]);
  assert.equal(c.newCariesSurfaces, 1); assert.equal(c.resolvedCariesSurfaces, 3);
  const a = amendExam(v2, "wrong tooth: 46 was 47", "dr-1", T);
  assert.equal(a.snapshot.version, 3); assert.equal(a.snapshot.supersedesVersion, 2); assert.equal(a.snapshot.amendReason, "wrong tooth: 46 was 47");
  assert.throws(() => amendExam(v2, "", "dr-1", T), /reason/);
});

test("legacy Clinic CL-07 statuses import without guessing", () => {
  assert.deepEqual(fromLegacyClinicStatus("MISSING"), { findings: [{ condition: "MISSING" }], needsRecharting: false });
  assert.deepEqual(fromLegacyClinicStatus("healthy"), { findings: [], needsRecharting: false });
  assert.deepEqual(fromLegacyClinicStatus("CARIES"), { findings: [], needsRecharting: true });
});

// ---------------- periodontal ----------------
const full = (pd: number, rec: number, bop: boolean): PerioTooth => ({ sites: Object.fromEntries(["DB", "B", "MB", "DL", "L", "ML"].map((k) => [k, { pdMm: pd, recessionMm: rec, bop, plaque: bop }])) as PerioTooth["sites"] });
test("six-site perio chart: validation, CAL = PD + recession, summary and change detection; never stages", () => {
  const th = DENTAL_CONFIG_DEFAULTS.perio;
  let s = startPerioChart({ chartId: "perio1", patientRef: "p1", by: "hyg-1", at: T });
  s = recordPerioTooth(s, 16, { ...full(3, 1, false), mobility: 1, furcation: 1 });
  s = recordPerioTooth(s, 11, full(5, 2, true));
  assert.throws(() => recordPerioTooth(s, 11, full(16, 0, false)), /0 to 15/);
  assert.throws(() => recordPerioTooth(s, 44, { ...full(3, 0, false), furcation: 2 }), /furcation/);
  assert.throws(() => recordPerioTooth(s, 11, full(2, -3, false)), /below zero/);
  assert.throws(() => recordPerioTooth(s, 11, { sites: { XX: { pdMm: 1, recessionMm: 0, bop: false } } as never }), /unknown site/);
  const v1 = signPerio(s, "dr-1", T);
  const sum = summarisePerio(v1, th);
  assert.equal(sum.sitesMeasured, 12); assert.equal(sum.bopPercent, 50); assert.equal(sum.plaquePercent, 50);
  assert.equal(sum.meanPdMm, 4); assert.equal(sum.meanCalMm, 5.5); assert.equal(sum.maxCalMm, 7);
  assert.equal(sum.sitesAtOrAbovePocket, 6); assert.equal(sum.sitesAtOrAboveDeep, 0); assert.equal(sum.teethWithMobility, 1); assert.equal(sum.teethWithFurcation, 1);
  assert.ok(!("stage" in sum) && !("grade" in sum));
  let s2 = startPerioChart({ chartId: "perio1", patientRef: "p1", by: "hyg-1", at: T, previous: v1 });
  assert.equal(s2.version, 2); assert.deepEqual(s2.findings, {});
  s2 = recordPerioTooth(s2, 16, full(5, 1, true)); s2 = recordPerioTooth(s2, 11, full(3, 2, false));
  const cmp = comparePerio(v1, signPerio(s2, "dr-1", T), th);
  assert.equal(cmp.worsened.length, 6); assert.equal(cmp.improved.length, 6); assert.equal(cmp.worsened[0]?.site.startsWith("16"), true);
});

// ---------------- treatment planning ----------------
const plan = () => draftPlan({ id: "pl1", patientRef: "p1", items: [
  { id: "scale", procedureCode: "KD-SCALE", phase: 1 },
  { id: "fill16", procedureCode: "KD-FILL-COMP", phase: 2, tooth: 16, surfaces: ["O", "M"], dependsOn: ["scale"] },
  { id: "rct36", procedureCode: "KD-RCT", phase: 2, tooth: 36, dependsOn: ["scale"] },
  { id: "crown36", procedureCode: "KD-CROWN", phase: 3, tooth: 36, dependsOn: ["rct36"] },
  { id: "imp46", procedureCode: "KD-IMPLANT", phase: 3, tooth: 46 },
] });

test("plan, payment and insurance machines are well formed and independent", () => {
  assert.deepEqual(checkMachine(planMachine, PLAN_STATES), []);
  assert.deepEqual(checkMachine(paymentMachine, PAYMENT_STATES), []);
  assert.deepEqual(checkMachine(insuranceMachine, INSURANCE_STATES), []);
  assert.deepEqual(checkMachine(implantSiteMachine, IMPLANT_STAGES), []);
  assert.deepEqual(checkMachine(orthoCaseMachine, ORTHO_STATES), []);
  assert.equal(new Set(PROCEDURES.map((p) => p.code)).size, PROCEDURES.length);
  assert.ok(PROCEDURES.every((p) => p.code.startsWith("KD-") && p.nameAr && p.nameEn));
});

test("plan validation rejects wrong teeth, surfaces, scopes and cycles", () => {
  for (const items of [
    [{ id: "a", procedureCode: "KD-FILL-COMP", phase: 1, tooth: 11, surfaces: ["O" as const] }],
    [{ id: "a", procedureCode: "KD-RCT", phase: 1 }],
    [{ id: "a", procedureCode: "KD-SRP-Q", phase: 1 }],
    [{ id: "a", procedureCode: "KD-PULPOTOMY", phase: 1, tooth: 16 }],
    [{ id: "a", procedureCode: "KD-NOPE", phase: 1 }],
    [{ id: "a", procedureCode: "KD-SCALE", phase: 1, dependsOn: ["b"] }, { id: "b", procedureCode: "KD-SCALE", phase: 1, dependsOn: ["a"] }],
  ]) assert.throws(() => draftPlan({ id: "x", patientRef: "p", items }), /PLAN_INVALID|.+/);
});

test("clinical status is gated by acceptance, consent, dependencies, tooth state and imaging; NEVER by payment or insurance", () => {
  const exam = signedExam([[46, [{ condition: "MISSING" }]], [36, [{ condition: "CARIES", surfaces: ["O"] }]]]);
  let p = plan();
  assert.deepEqual(canStartItem(p, "scale", { availableImaging: [] }).reasons, ["PLAN_NOT_ACCEPTED"]);
  p = planEvent(p, "present", o());
  assert.throws(() => planEvent(p, "accept", o()), /acceptPlan/);
  assert.throws(() => acceptPlan(p, { by: "PATIENT", consentRef: "", patientIsMinor: false }, o()), /consent/);
  assert.throws(() => acceptPlan(p, { by: "PATIENT", consentRef: "c1", patientIsMinor: true }, o()), /guardian/);
  p = acceptPlan(p, { by: "PATIENT", consentRef: "c1", patientIsMinor: false }, o());
  assert.equal(p.clinical.state, "ACCEPTED"); assert.ok(p.acceptedDigest);
  // Payment unpaid and insurance denied: scaling still starts.
  p = itemInsuranceEvent(p, "scale", "require_preauth", o()); p = itemInsuranceEvent(p, "scale", "submit", o()); p = itemInsuranceEvent(p, "scale", "deny", o());
  const d = canStartItem(p, "scale", { availableImaging: [], latestExam: exam, paymentState: "UNBILLED", insuranceState: "DENIED" });
  assert.deepEqual(d, { allowed: true, reasons: [] });
  assert.deepEqual(canStartItem(p, "fill16", { availableImaging: [], latestExam: exam }).reasons, ["DEPENDENCY_NOT_DONE"]);
  p = completeSession(p, "scale", { availableImaging: [], latestExam: exam }, o());
  assert.equal(p.clinical.state, "IN_PROGRESS");
  assert.deepEqual(canStartItem(p, "rct36", { availableImaging: [], latestExam: exam }).reasons.sort(), ["IMAGING_REQUIRED", "ITEM_CONSENT_REQUIRED"]);
  p = recordItemConsent(p, "rct36", "c-rct");
  assert.ok(canStartItem(p, "rct36", { availableImaging: ["PERIAPICAL"], latestExam: exam }).allowed);
  // Implant on a MISSING tooth is allowed (replaces it); a filling on a missing tooth is not.
  p = recordItemConsent(p, "imp46", "c-imp");
  assert.ok(canStartItem(p, "imp46", { availableImaging: ["CBCT"], latestExam: exam }).allowed);
  const p2 = draftPlan({ id: "pl2", patientRef: "p1", items: [{ id: "f", procedureCode: "KD-FILL-COMP", phase: 1, tooth: 46, surfaces: ["O"] }] });
  const p2a = acceptPlan(planEvent(p2, "present", o()), { by: "PATIENT", consentRef: "c", patientIsMinor: false }, o());
  assert.deepEqual(canStartItem(p2a, "f", { availableImaging: [], latestExam: exam }).reasons, ["TOOTH_ABSENT"]);
  // A plan changed after acceptance cannot proceed until accepted again.
  const tampered = { ...p, items: p.items.map((i) => (i.id === "fill16" ? { ...i, surfaces: ["O" as const] } : i)) };
  assert.ok(canStartItem(tampered, "fill16", { availableImaging: [], latestExam: exam }).reasons.includes("PLAN_CHANGED_SINCE_ACCEPTANCE"));
});

test("multi-session items, completion of the plan, deferral and cancellation; payment runs on its own", () => {
  const exam = signedExam([[46, [{ condition: "MISSING" }]]]);
  const ctx = { availableImaging: ["PERIAPICAL", "CBCT"], latestExam: exam };
  let p = acceptPlan(planEvent(plan(), "present", o()), { by: "PATIENT", consentRef: "c1", patientIsMinor: false }, o());
  for (const id of ["rct36", "crown36", "imp46"]) p = recordItemConsent(p, id, `c-${id}`);
  p = completeSession(p, "scale", ctx, o()); p = completeSession(p, "fill16", ctx, o());
  p = completeSession(p, "rct36", ctx, o());
  assert.equal(p.items.find((i) => i.id === "rct36")?.status, "IN_PROGRESS");
  p = completeSession(p, "rct36", ctx, o());
  p = setItemStatus(p, "imp46", "DEFERRED", "patient will decide after the crown");
  assert.throws(() => setItemStatus(p, "scale", "CANCELLED", "x"), /completed/);
  p = completeSession(p, "crown36", ctx, o()); p = completeSession(p, "crown36", ctx, o());
  assert.equal(p.clinical.state, "COMPLETED", "deferred items do not hold the plan open");
  p = itemPaymentEvent(p, "crown36", "invoice", o()); p = itemPaymentEvent(p, "crown36", "pay_part", o());
  const st = planStatus(p);
  assert.equal(st.clinical, "COMPLETED"); assert.equal(st.payment.PARTIALLY_PAID, 1); assert.equal(st.progress.percent, 100);
});

test("estimates come only from the organisation's price list; a missing price is reported, never invented", () => {
  const e = estimatePlan(plan(), { currency: "EGP", pricesMinor: { "KD-SCALE": 50000, "KD-FILL-COMP": 80000 } });
  assert.equal(e.complete, false); assert.deepEqual(e.missingPrices.sort(), ["KD-CROWN", "KD-IMPLANT", "KD-RCT"]);
  assert.equal(e.totalMinor, 130000); assert.equal(e.lines.find((l) => l.code === "KD-RCT")?.priceMinor, null);
});

// ---------------- specialties ----------------
test("eight specialty workflows exist with Arabic and English names", () => {
  assert.equal(SPECIALTIES.length, 8);
  for (const s of SPECIALTIES) { assert.equal(SPECIALTY_WORKFLOWS[s].specialty, s); assert.ok(SPECIALTY_NAMES[s].ar && SPECIALTY_NAMES[s].en); }
  for (const s of SPECIALTIES.filter((x) => x !== "GENERAL")) assert.ok(PROCEDURES.some((p) => p.specialty === s), `${s} has procedures`);
});

test("endodontics: canal records validated, obturation needs master apical files", () => {
  assert.deepEqual(validateEndo({ tooth: 36, by: "dr", canals: [{ canal: "MB", workingLengthMm: 20.5, referencePoint: "MB cusp", method: "BOTH" }, { canal: "D", workingLengthMm: 21, referencePoint: "D cusp", method: "APEX_LOCATOR" }] }), []);
  assert.ok(validateEndo({ tooth: 36, by: "dr", canals: [{ canal: "MB", workingLengthMm: 40, referencePoint: "", method: "BOTH" }, { canal: "MB", workingLengthMm: 20, referencePoint: "x", method: "BOTH" }], obturation: { technique: "warm vertical", sealer: "x", at: T } }).length >= 4);
});

test("implantology: site must be missing, fixture lot traceability, stages, failure needs reason, lot recall", () => {
  const exam = signedExam([[46, [{ condition: "MISSING" }]]]);
  assert.throws(() => planImplant("i0", "p1", 36, exam), /MISSING/); assert.throws(() => planImplant("i0", "p1", 85, exam), /primary/);
  let s = planImplant("i1", "p1", 46, exam);
  assert.throws(() => placeImplant(s, { manufacturer: "M", system: "S", reference: "R", lot: "", diameterMm: 4, lengthMm: 10 }, o()), /lot/);
  s = placeImplant(s, { manufacturer: "M", system: "S", reference: "R", lot: "L1", diameterMm: 4.1, lengthMm: 10, insertionTorqueNcm: 35, isq: 70 }, o());
  s = implantEvent(s, "heal", o()); s = implantEvent(s, "uncover", o()); s = implantEvent(s, "restore", o());
  assert.equal(s.stage.state, "RESTORED");
  assert.throws(() => implantEvent(s, "fail", o()), /why/);
  assert.deepEqual(sitesWithLot([s], "M", "L1"), ["i1"]); assert.deepEqual(sitesWithLot([s], "M", "L2"), []);
});

test("orthodontics: records gate planning, aligner counter, discontinuation needs reason", () => {
  assert.throws(() => openOrthoCase("o1", "p1", "ALIGNER"), /aligners/);
  let c = openOrthoCase("o1", "p1", "ALIGNER", 2);
  assert.throws(() => orthoEvent(c, "records_done", o()), /RECORDS_MISSING|photos/);
  c = { ...c, records: ["photos", "impressions-or-scan", "ceph-or-opg"] };
  c = orthoEvent(c, "records_done", o()); assert.throws(() => advanceAligner(c), /active/);
  c = orthoEvent(c, "start_active", o()); c = advanceAligner(c); c = advanceAligner(c);
  assert.throws(() => advanceAligner(c), /refine/);
  assert.throws(() => orthoEvent(c, "discontinue", o()), /why/);
  c = orthoEvent(c, "debond", o()); c = orthoEvent(c, "close", o()); assert.equal(c.state.state, "CLOSED");
});

test("pediatric and oral surgery records; minor age is configurable", () => {
  assert.deepEqual(validatePediatricVisit({ behaviourFrankl: 3, cariesRiskByClinician: "HIGH", guardianPresent: true, guardianRef: "g1" }), []);
  assert.ok(validatePediatricVisit({ behaviourFrankl: 3, cariesRiskByClinician: "LOW", guardianPresent: false }).length);
  assert.equal(isMinor("2007-01-11", T, 21), true); assert.equal(isMinor("2006-01-10", T, 21), false); assert.equal(isMinor("2009-01-11", T, 18), true); assert.equal(isMinor("2008-01-10", T, 18), false);
  assert.deepEqual(validateSurgery({ teeth: [38], asaClassByClinician: 1, consentRef: "c", anaesthesia: [{ agent: "articaine", cartridges: 2, lot: "A1" }], postOpInstructionsGiven: true }), []);
  assert.equal(validateSurgery({ teeth: [38], asaClassByClinician: 7 as never, consentRef: "", anaesthesia: [{ agent: "x", cartridges: 0, lot: "" }], postOpInstructionsGiven: false }).length, 5);
});

// ---------------- dental lab work orders ----------------
test("dental lab work orders are prosthetic work, not specimens; bridge contiguity, shade, disinfection, remake loop, overdue", () => {
  const base = { id: "w1", patientRef: "p1", planItemIds: ["crown36"], vendor: { kind: "EXTERNAL" as const, vendorId: "lab-9" }, impression: { kind: "PHYSICAL" as const }, dueAt: "2027-01-17T00:00:00Z" };
  assert.throws(() => draftWorkOrder({ ...base, items: [{ type: "CROWN", teeth: [36], material: "ZIRCONIA" }] }), /shade/);
  assert.throws(() => draftWorkOrder({ ...base, items: [{ type: "BRIDGE", teeth: [35, 37, 38], material: "FULL_METAL" }] }), /contiguous/);
  assert.throws(() => draftWorkOrder({ ...base, items: [{ type: "BRIDGE", teeth: [11, 21, 31], material: "FULL_METAL" }] }), /one arch/);
  assert.doesNotThrow(() => draftWorkOrder({ ...base, items: [{ type: "BRIDGE", teeth: [11, 21, 22], material: "ZIRCONIA", shade: "A2" }] }), "bridge across the midline is contiguous");
  assert.throws(() => draftWorkOrder({ ...base, impression: { kind: "DIGITAL_SCAN" }, items: [{ type: "NIGHT_GUARD", teeth: [], arch: "UPPER", material: "THERMOPLASTIC" }] }), /file reference/);
  let w = draftWorkOrder({ ...base, items: [{ type: "CROWN", teeth: [36], material: "ZIRCONIA", shade: "A2" }] });
  assert.equal(w.kind, DENTAL_WORK_ORDER_KIND); assert.ok(!("specimen" in w) && !("specimenType" in w));
  assert.throws(() => workOrderEvent(w, "send", o()), /disinfection/);
  w = recordDisinfection(w, { by: "asst-1", at: T, agent: "hypochlorite" });
  for (const e of ["send", "vendor_accept", "start_production"] as const) w = workOrderEvent(w, e, o());
  assert.equal(workOrderOverview(w, "2027-01-20T00:00:00Z").overdue, true);
  w = workOrderEvent(w, "ship", o()); w = workOrderEvent(w, "receive", o());
  assert.throws(() => workOrderEvent(w, "request_remake", o()), /reason/);
  w = workOrderEvent(w, "request_remake", o({ note: "open margin" })); w = workOrderEvent(w, "start_production", o()); w = workOrderEvent(w, "ship", o()); w = workOrderEvent(w, "receive", o()); w = workOrderEvent(w, "complete", o());
  const ov = workOrderOverview(w, "2027-01-20T00:00:00Z"); assert.equal(ov.state, "COMPLETED"); assert.equal(ov.remakes, 1); assert.equal(ov.overdue, false);
});

// ---------------- sterilization (safety controls) ----------------
const policy: SterilizationPolicy = { programs: { "STEAM-134": { minTemperatureC: 134, minHoldMinutes: 3, requiresBowieDick: false } }, requireChemicalIndicator: true, requireBiPassBeforeRelease: false, packShelfLifeDays: 30, approvedBy: "ic-officer" };
const cycle = (id: string, num: number, over: Partial<SterilizerCycle> = {}): SterilizerCycle => ({ id, sterilizerId: "ac1", cycleNumber: num, program: "STEAM-134", startedAt: T, operatorId: "asst-1", measured: { temperatureC: 134, holdMinutes: 4 }, chemicalIndicator: "PASS", biologicalIndicator: "NOT_TESTED", ...over });
test("sterilization: no policy => nothing released; failures and shortfalls fail; pack use is traced and guarded", () => {
  assert.equal(decideCycle(cycle("c", 1), undefined).decision, "QUARANTINED");
  assert.equal(decideCycle(cycle("c", 1), policy).decision, "RELEASED");
  assert.equal(decideCycle(cycle("c", 1, { measured: { temperatureC: 130, holdMinutes: 4 } }), policy).decision, "FAILED");
  assert.equal(decideCycle(cycle("c", 1, { chemicalIndicator: "FAIL" }), policy).decision, "FAILED");
  assert.equal(decideCycle(cycle("c", 1, { chemicalIndicator: "NOT_USED" }), policy).decision, "QUARANTINED");
  assert.equal(decideCycle(cycle("c", 1, { program: "UNKNOWN" }), policy).decision, "QUARANTINED");
  assert.equal(decideCycle(cycle("c", 1), { ...policy, requireBiPassBeforeRelease: true }).decision, "QUARANTINED");
  const c1 = cycle("c1", 1); const pk = packPack({ id: "pk1", label: "Exam kit", cycle: c1, packedAt: T, policy });
  const used = usePack(pk, c1, policy, { visitRef: "v1", patientRef: "p1", at: T, by: "asst-1" });
  assert.throws(() => usePack(used, c1, policy, { visitRef: "v2", patientRef: "p2", at: T, by: "asst-1" }), /reprocessed before reuse/);
  assert.throws(() => usePack(pk, c1, policy, { visitRef: "v2", patientRef: "p2", at: "2027-03-01T00:00:00Z", by: "a" }), /reprocess/);
  assert.throws(() => usePack(pk, cycle("c1", 1, { chemicalIndicator: "FAIL" }), policy, { visitRef: "v", patientRef: "p", at: T, by: "a" }), /FAILED/);
});
test("biological indicator failure recalls every pack since the last passing BI and lists exposed visits", () => {
  const cs = [cycle("c1", 1, { biologicalIndicator: "PASS" }), cycle("c2", 2), cycle("c3", 3), cycle("c4", 4, { biologicalIndicator: "FAIL" }), cycle("x9", 9, { sterilizerId: "ac2" })];
  const packs = [
    { ...packPack({ id: "p1", label: "a", cycle: cs[0]!, packedAt: T, policy }), usedFor: { visitRef: "v1", patientRef: "pa", at: T, by: "a" } },
    { ...packPack({ id: "p2", label: "a", cycle: cs[1]!, packedAt: T, policy }), usedFor: { visitRef: "v2", patientRef: "pb", at: T, by: "a" } },
    packPack({ id: "p3", label: "a", cycle: cs[2]!, packedAt: T, policy }),
    packPack({ id: "p4", label: "a", cycle: cs[4]!, packedAt: T, policy }),
  ];
  const r = recallAfterBiFailure(cs[3]!, cs, packs);
  assert.deepEqual(r.affectedCycles.sort(), ["c2", "c3", "c4"]); assert.deepEqual(r.recalledPacks, ["p3"]); assert.deepEqual(r.exposedVisits, [{ packId: "p2", visitRef: "v2", patientRef: "pb" }]);
  assert.throws(() => recallAfterBiFailure(cs[1]!, cs, packs), /failed biological/);
});
test("no sterilization or safety control is a feature flag (ADR-025)", () => {
  for (const f of dentalManifest.featureFlags) assert.ok(!/steril|disinfect|indicator|recall|consent|pregnan/.test(f.key), f.key);
});

// ---------------- chairs, equipment, imaging ----------------
test("chairs: conflicts include turnover; out-of-service chairs refuse; equipment usability", () => {
  const b = [{ chairId: "ch1", appointmentRef: "a1", start: "2027-01-10T09:00:00Z", end: "2027-01-10T09:30:00Z" }];
  assert.equal(chairConflicts(b, { chairId: "ch1", appointmentRef: "a2", start: "2027-01-10T09:30:00Z", end: "2027-01-10T10:00:00Z" }).length, 0);
  assert.equal(chairConflicts(b, { chairId: "ch1", appointmentRef: "a2", start: "2027-01-10T09:30:00Z", end: "2027-01-10T10:00:00Z" }, 15).length, 1);
  assert.equal(chairConflicts(b, { chairId: "ch2", appointmentRef: "a2", start: "2027-01-10T09:00:00Z", end: "2027-01-10T09:30:00Z" }).length, 0);
  assert.throws(() => assignChair({ id: "ch1", branchId: "b", label: "1", status: "MAINTENANCE", capabilities: [] }, [], b[0]!), /MAINTENANCE/);
  assert.throws(() => assignChair({ id: "ch1", branchId: "b", label: "1", status: "ACTIVE", capabilities: [] }, b, { ...b[0]!, appointmentRef: "a3" }), /already booked/);
  const x: Equipment = { id: "e1", branchId: "b", kind: "XRAY_INTRAORAL", serial: "s", status: "ACTIVE", nextServiceDue: "2027-06-01T00:00:00Z" };
  assert.deepEqual(equipmentUsable(x, T).reasons, ["RADIATION_LICENCE_NOT_RECORDED"]);
  assert.deepEqual(equipmentUsable({ ...x, radiationLicenceRef: "LIC-1", nextServiceDue: "2027-01-01T00:00:00Z" }, T).reasons, ["SERVICE_OVERDUE"]);
});
test("imaging reuses the radiology engine: justification, pregnancy decision, device checks, DICOM mapping", () => {
  const dev: Equipment = { id: "e1", branchId: "b", kind: "XRAY_INTRAORAL", serial: "s", status: "ACTIVE", radiationLicenceRef: "LIC-1" };
  const r = { id: "im1", patientRef: "p1", modality: "PERIAPICAL" as const, teeth: [36], justification: "pain on percussion 36", requestedBy: "dr-1", route: "IN_CLINIC" as const, pregnancy: "NOT_PREGNANT" as const, deviceId: "e1" };
  assert.deepEqual(validateImagingRequest(r, dev, T), []);
  assert.ok(validateImagingRequest({ ...r, justification: "" }, dev, T).some((m) => /justification/.test(m)));
  assert.ok(validateImagingRequest({ ...r, pregnancy: "UNKNOWN" }, dev, T).some((m) => /pregnancy/.test(m)));
  assert.deepEqual(validateImagingRequest({ ...r, pregnancy: "PREGNANT", pregnancyOverride: { by: "dr-1", reason: "acute infection, lead apron" } }, dev, T), []);
  assert.ok(validateImagingRequest({ ...r, modality: "CBCT" }, dev, T).some((m) => /cannot take/.test(m)));
  assert.ok(validateImagingRequest({ ...r, teeth: [] }, dev, T).some((m) => /teeth/.test(m)));
  const ref = toRadiologyReferral({ ...r, modality: "CBCT", route: "RADIOLOGY_REFERRAL", teeth: [46] });
  assert.equal(ref.modalityCode, "CT"); assert.equal(ref.bodyPart, "JAW"); assert.throws(() => toRadiologyReferral(r), /not referred/);
  assert.deepEqual(imagingAvailableFor([{ studyInstanceUid: "1.2", modality: "CBCT", takenAt: "2026-12-01T00:00:00Z", teeth: [46] }, { studyInstanceUid: "1.3", modality: "PANORAMIC", takenAt: "2025-01-01T00:00:00Z", teeth: [] }], 180, T, 46), ["CBCT"]);
});

// ---------------- marketplace, localization, config, events ----------------
test("Kiorex dental category never duplicates a dentist listing", () => {
  const ops = planDentalListings(
    [{ listingId: "L1", practitionerKey: "dr-a", clinicId: "c1", specialty: "DENTISTRY", serviceTypes: ["dental_consultation"] }],
    [
      { practitionerKey: "dr-a", clinicId: "c1", verified: true, services: ["dental_consultation", "dental_cleaning", "dental_cleaning"] },
      { practitionerKey: "dr-a", clinicId: "c1", verified: true, services: ["implant_consultation"] },
      { practitionerKey: "dr-b", clinicId: "c1", verified: true, services: ["orthodontic_consultation"] },
      { practitionerKey: "dr-c", clinicId: "c1", verified: false, services: ["dental_consultation"] },
      { practitionerKey: "dr-d", clinicId: "c1", verified: true, services: [] },
    ]);
  assert.deepEqual(ops, [
    { op: "ATTACH_SERVICES", listingId: "L1", serviceTypes: ["dental_cleaning"] },
    { op: "CREATE_LISTING", practitionerKey: "dr-b", clinicId: "c1", category: "dental", serviceTypes: ["orthodontic_consultation"] },
    { op: "SKIP", practitionerKey: "dr-c", reason: "NOT_VERIFIED" },
    { op: "SKIP", practitionerKey: "dr-d", reason: "NO_SERVICES" },
  ]);
  assert.equal(ops.filter((x) => x.op === "CREATE_LISTING" && x.practitionerKey === "dr-a").length, 0);
});
test("Egypt localization: Arabic names for all 52 teeth, surfaces, conditions; Arabic-Indic digits; EGP", () => {
  for (const t of dentitionTeeth("MIXED")) { assert.ok(toothName(t, "ar").length > 5); assert.ok(/^(Upper|Lower) (right|left)/.test(toothName(t, "en"))); }
  assert.equal(toothName(16, "en"), "Upper right first molar"); assert.equal(toothName(16, "ar"), "الضرس الأول (الفك العلوي، الجهة اليمنى)");
  assert.equal(toothLabel(36, "FDI", "ar", true).startsWith("٣٦"), true); assert.equal(toothLabel(36, "UNIVERSAL", "en"), "19 · Lower left first molar");
  assert.equal(toArabicDigits("A2 12"), "A٢ ١٢");
  assert.ok(Object.values(SURFACE_NAMES).every((s) => s.ar && s.en)); assert.ok(Object.values(CONDITION_NAMES).every((s) => s.ar && s.en));
  assert.match(formatEgp(150000, "en"), /1,500/);
});
test("config: defaults restrictive, layered resolution, validation; no price and no sterilization default", () => {
  assert.equal(DENTAL_CONFIG_DEFAULTS.numbering, "FDI"); assert.equal(DENTAL_CONFIG_DEFAULTS.currency, "EGP"); assert.equal(DENTAL_CONFIG_DEFAULTS.sterilization, undefined);
  assert.ok(!JSON.stringify(DENTAL_CONFIG_DEFAULTS).match(/price/i));
  const c = resolveDentalConfig({ minorAgeYears: 18 }, { perio: { pocketFlagMm: 5, deepPocketMm: 7, changeFlagMm: 2 } }, { numbering: "UNIVERSAL" });
  assert.equal(c.minorAgeYears, 18); assert.equal(c.perio.pocketFlagMm, 5); assert.equal(c.numbering, "UNIVERSAL"); assert.equal(c.chairTurnoverMinutes, 15);
  assert.deepEqual(validateDentalConfig(c), []);
  assert.equal(validateDentalConfig({ minorAgeYears: 12, currency: "egp", perio: { pocketFlagMm: 8, deepPocketMm: 6, changeFlagMm: 0 }, sterilization: { ...policy, approvedBy: "", programs: {} } }).length, 5);
});
test("events carry ids only (no PHI); manifest events match the domain list; ports map to existing engines", () => {
  const names = Object.keys(DENTAL_EVENTS);
  assert.deepEqual(dentalManifest.events.map((e) => e.name).sort(), names.sort());
  for (const [, d] of Object.entries(DENTAL_EVENTS)) for (const f of d.fields) assert.ok(!/name|note|finding|phone|dob|depth|reason/i.test(f), f);
  assert.ok(DENTAL_PORTS.every((p) => p.existingImplementation.length > 10));
  assert.equal(DENTAL_PORTS.filter((p) => p.status === "NOT_BUILT_DEFINE_PORT").map((p) => p.name).join(), "InsurancePort");
});
