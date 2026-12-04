// KVF 1.4 vertical world-class modules (gap rows S01, S02, S03, S05, S09, S11, S21, S23), checked against @kiorex/contracts 1.56.0: every event payload
// validates against the published schema, every flag key exists in the catalogue with its founder default and orgScope, enums match the shared types.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  WORLD_CLASS_FEATURES, FEATURE_VERTICALS, VERTICAL_PRODUCTS, verticalFeatureFlag, freeSlots, placeHold, resolveHold, holdsToExpire, holdActive, depositFor, bookingHeldData, bookingHoldResolvedData,
  zonedTime, localDate, HOLD_CHANNELS, candidatesFor, makeOffers, answerOffer, lapsedOffers, checkTemplate, publishTemplate, nextVersion, retireTemplate, submitForm, diffAnswers, formSubmittedData,
  answersDigest, templateDigest, FORM_KINDS, FIELD_KINDS, FORM_CHANNELS, makeInstalmentPlan, instalmentStatus, computeKpis, toCsv, KPI_DEFINITIONS, checkEquipment, maintenanceDue, recordMaintenance,
  openDowntime, closeDowntime, blockingIntervals, receiveReferral, moveReferral, releaseResult, issueReferrerLink, openReferrerLink, revokeReferrerLink, referrerView,
  DENTAL_QUEUE, RADIOLOGY_QUEUE, effectiveRank, rankWaiting, queuePosition, queueNext, queueBoard, ticketLabel, averageMinutes, checkinToken, readCheckinToken, VERTICAL_AGGREGATES, toWireEnvelope, contractPortFrom,
} from "../src/index.ts";
import type { BookingHold, FormTemplate, WaitlistEntry, Equipment, VisitFact } from "../src/index.ts";

const req = createRequire(import.meta.url);
const contracts = req("@kiorex/contracts") as { validateEvent(t: string, e: unknown): { valid: boolean; errors?: string[] }; evaluateFlag(s: null, k: string, c?: Record<string, unknown>): { enabled: boolean; reason: string }; EVENT_SCHEMAS: unknown; signWebhook: never };
const pkg = req("@kiorex/contracts/package.json") as { version: string };
const catalogue = (req("@kiorex/contracts/flags/catalogue.json") as { flags: { key: string; launchLocked: boolean; orgScope?: { editions?: string[]; packs?: string[] } }[] }).flags;
const contractsDir = dirname(req.resolve("@kiorex/contracts/package.json"));
const schema = (n: string) => JSON.parse(readFileSync(join(contractsDir, n), "utf8"));
const port = contractPortFrom(contracts as never);
const wire = (name: string, data: Record<string, unknown>) => toWireEnvelope({ eventId: `ev-${name}`, name, occurredAt: "2027-03-04T09:12:44.000Z", tenantId: String(data.orgRef), payload: data }, VERTICAL_AGGREGATES, port);
const valid = (name: string, data: Record<string, unknown>) => { const r = contracts.validateEvent(name, wire(name, data)); assert.equal(r.valid, true, `${name}: ${(r.errors ?? []).join("; ")}`); };

test("pins contracts 1.56.0 or later", () => { const [maj, min] = pkg.version.split(".").map(Number) as [number, number]; assert.ok(maj > 1 || min >= 56, pkg.version); });

test("flags: every feature/vertical pair is in the 1.56.0 catalogue, ON by default, Nurse scoped to the NURSE edition and Physio to pack_physio", () => {
  const keys = new Map(catalogue.map((f) => [f.key, f]));
  for (const feature of Object.values(WORLD_CLASS_FEATURES)) for (const v of FEATURE_VERTICALS[feature]) {
    const k = verticalFeatureFlag(v, feature)!; const f = keys.get(k); assert.ok(f, `${k} is in the catalogue`);
    assert.equal(f!.launchLocked, false, `${k} is not launch-locked`);
    if (v === "NURSE") assert.deepEqual(f!.orgScope?.editions, ["NURSE"]);
    if (v === "PHYSIO") assert.deepEqual(f!.orgScope?.packs, ["pack_physio"]);
    const on = contracts.evaluateFlag(null, k, v === "NURSE" ? { edition: "NURSE" } : v === "PHYSIO" ? { edition: "CLINIC", packs: ["pack_physio"] } : {});
    assert.equal(on.enabled, true, `${k} is ON by default in scope`);
    if (v === "NURSE" || v === "PHYSIO") assert.equal(contracts.evaluateFlag(null, k, { edition: "CLINIC", packs: [] }).enabled, false, `${k} is OFF for a general clinic`);
  }
  assert.equal(verticalFeatureFlag("PHARMACY", "online_booking"), null, "not every vertical gets every feature");
  assert.equal(verticalFeatureFlag("RADIOLOGY", "instalments"), null);
});

// ---------------------------------------------------------------------------------------------------------------- S01 scheduling and holds
const TZ = "Africa/Cairo";
const NOW = "2027-03-01T06:00:00.000Z"; // Monday 08:00 Cairo
const rule = { serviceRef: "svc_clean", durationMinutes: 30, timeZone: TZ, hours: [{ weekday: 1, from: "09:00", to: "12:00" }, { weekday: 2, from: "09:00", to: "10:00" }], leadMinutes: 60 };
test("S01: slots follow local opening hours, skip busy time widened by the turnover buffer, respect lead time and horizon", () => {
  assert.equal(new Date(zonedTime("2027-03-01", "09:00", TZ)).toISOString(), "2027-03-01T07:00:00.000Z");
  assert.equal(localDate("2027-03-01T22:30:00.000Z", TZ), "2027-03-02");
  const s = freeSlots(rule, { from: "2027-03-01T00:00:00.000Z", to: "2027-03-03T00:00:00.000Z", now: NOW, busy: [] });
  assert.equal(s.length, 6 + 2); assert.equal(s[0]!.startsAt, "2027-03-01T07:00:00.000Z");
  const busy = freeSlots({ ...rule, bufferMinutes: 10 }, { from: "2027-03-01T00:00:00.000Z", to: "2027-03-02T00:00:00.000Z", now: NOW, busy: [{ startsAt: "2027-03-01T08:00:00.000Z", endsAt: "2027-03-01T08:30:00.000Z" }] });
  assert.deepEqual(busy.map((x) => x.startsAt.slice(11, 16)), ["07:00", "09:00", "09:30"], "07:30 and 08:30 are inside the 10-minute buffer, 08:00 is booked");
  assert.equal(freeSlots(rule, { from: "2027-03-01T00:00:00.000Z", to: "2027-03-02T00:00:00.000Z", now: "2027-03-01T07:10:00.000Z", busy: [] })[0]!.startsAt, "2027-03-01T08:30:00.000Z", "lead time of 60 minutes");
  assert.throws(() => freeSlots({ ...rule, hours: [{ weekday: 1, from: "12:00", to: "09:00" }] }, { from: NOW, to: NOW, now: NOW, busy: [] }), /time range/);
  assert.throws(() => freeSlots({ ...rule, timeZone: "Mars/Olympus" }, { from: NOW, to: NOW, now: NOW, busy: [] }), /time zone/);
});
test("S01: a hold blocks the slot until confirmed or expired; double booking is refused; resolutions are idempotent; payloads match the contract", () => {
  const base = { holdId: "hold_1", product: "DENTAL" as const, orgRef: "org_1", serviceRef: "svc_clean", startsAt: "2027-03-01T08:00:00.000Z", endsAt: "2027-03-01T08:30:00.000Z", channel: "KIOREX_APP" as const, patientRef: "pt_1", depositRequiredMinor: depositFor(80000, { kind: "PERCENT", percent: 25 }), currency: "EGP" };
  assert.equal(base.depositRequiredMinor, 20000);
  const h = placeHold(base, { now: NOW, bookings: [], holds: [] });
  assert.equal(h.state, "HELD"); assert.equal(h.holdExpiresAt, "2027-03-01T06:10:00.000Z");
  assert.throws(() => placeHold({ ...base, holdId: "hold_2" }, { now: NOW, bookings: [], holds: [h] }), (e: any) => e.code === "SLOT_TAKEN");
  assert.equal(placeHold({ ...base, holdId: "hold_2" }, { now: "2027-03-01T06:11:00.000Z", bookings: [], holds: [h] }).state, "HELD", "an expired hold no longer blocks");
  assert.throws(() => placeHold({ ...base, holdId: "hold_3" }, { now: NOW, bookings: [{ startsAt: "2027-03-01T08:15:00.000Z", endsAt: "2027-03-01T08:45:00.000Z" }], holds: [] }), /taken/);
  assert.throws(() => placeHold({ ...base, startsAt: "2027-03-01T05:00:00.000Z", endsAt: "2027-03-01T05:30:00.000Z" }, { now: NOW, bookings: [], holds: [] }), (e: any) => e.code === "SLOT_NOT_BOOKABLE");
  assert.throws(() => placeHold({ ...base, holdMinutes: 31 }, { now: NOW, bookings: [], holds: [] }), /1 to 30/);
  assert.throws(() => placeHold({ ...base, currency: "" }, { now: NOW, bookings: [], holds: [] }), /currency/);
  const c = resolveHold(h, "CONFIRMED", { now: "2027-03-01T06:05:00.000Z", bookingRef: "bk_1" }); assert.equal(c.state, "CONFIRMED");
  assert.equal(resolveHold(c, "CONFIRMED", { now: "2027-03-01T06:06:00.000Z", bookingRef: "bk_1" }), c, "idempotent");
  assert.throws(() => resolveHold(c, "RELEASED", { now: NOW }), /already CONFIRMED/);
  assert.throws(() => resolveHold(h, "CONFIRMED", { now: "2027-03-01T06:10:00.000Z", bookingRef: "bk_1" }), (e: any) => e.code === "HOLD_EXPIRED");
  assert.throws(() => resolveHold(h, "EXPIRED", { now: NOW }), /not run out/);
  assert.deepEqual(holdsToExpire([h, c], "2027-03-01T06:10:00.000Z").map((x) => x.holdId), ["hold_1"]);
  assert.equal(holdActive(h, NOW), true);
  const ex = resolveHold(h, "EXPIRED", { now: "2027-03-01T06:10:00.000Z" });
  valid("VerticalBookingHeld", bookingHeldData(h)); valid("VerticalBookingHoldResolved", bookingHoldResolvedData(c)); valid("VerticalBookingHoldResolved", bookingHoldResolvedData(ex));
  assert.ok(!("patientName" in bookingHeldData(h)));
  assert.deepEqual([...HOLD_CHANNELS].sort(), [...schema("events/VerticalBookingHeld.schema.json").properties.data.properties.channel.enum].sort());
  assert.deepEqual([...VERTICAL_PRODUCTS].sort(), [...schema("events/VerticalBookingHeld.schema.json").properties.data.properties.product.enum].sort());
});

// ---------------------------------------------------------------------------------------------------------------- S02 waitlist
test("S02: candidates by priority then arrival within their window; first acceptance wins, others are told it went; offers lapse; no consent means phone only", () => {
  const e = (id: string, x: Partial<WaitlistEntry> = {}): WaitlistEntry => ({ entryId: id, patientRef: `p_${id}`, serviceRef: "svc_impl", priority: "ROUTINE", joinedAt: "2027-02-01T08:00:00.000Z", state: "WAITING", contactConsent: true, ...x });
  const slot = { startsAt: "2027-03-02T14:00:00.000Z", endsAt: "2027-03-02T14:30:00.000Z", serviceRef: "svc_impl", weekday: 2, slotRef: "slot_1" };
  const list = [e("a"), e("b", { priority: "URGENT", joinedAt: "2027-02-20T08:00:00.000Z" }), e("c", { joinedAt: "2027-01-01T08:00:00.000Z" }), e("d", { weekdays: [4] }), e("e", { latest: "2027-03-01T00:00:00.000Z" }), e("f", { contactConsent: false }), e("g", { serviceRef: "other" })];
  const c = candidatesFor(list, slot);
  assert.deepEqual(c.message.map((x) => x.entryId), ["b", "c", "a"]); assert.deepEqual(c.phoneOnly.map((x) => x.entryId), ["f"]);
  let n = 0; const offers = makeOffers(slot, c.message, { now: "2027-03-02T10:00:00.000Z", newId: () => `o${++n}`, fanOut: 2 });
  assert.equal(offers.length, 2); assert.equal(offers[0]!.expiresAt, "2027-03-02T10:30:00.000Z");
  const first = answerOffer(offers, "o2", "ACCEPT", "2027-03-02T10:05:00.000Z"); assert.equal(first.result, "ACCEPTED");
  assert.equal(first.offers.find((x) => x.offerId === "o1")!.state, "TAKEN");
  assert.equal(answerOffer(first.offers, "o1", "ACCEPT", "2027-03-02T10:06:00.000Z").result, "TAKEN");
  assert.equal(answerOffer(offers, "o1", "ACCEPT", "2027-03-02T10:31:00.000Z").result, "LAPSED");
  assert.equal(answerOffer(offers, "o1", "DECLINE", "2027-03-02T10:01:00.000Z").result, "DECLINED");
  assert.equal(lapsedOffers(offers, "2027-03-02T10:30:00.000Z").length, 2);
  assert.throws(() => makeOffers({ ...slot, startsAt: "2027-03-02T09:00:00.000Z" }, c.message, { now: "2027-03-02T10:00:00.000Z", newId: () => "x" }), /already started/);
});

// ---------------------------------------------------------------------------------------------------------------- S03 forms
const T0 = "2027-03-01T08:00:00.000Z";
const tpl = (x: Partial<FormTemplate> = {}): FormTemplate => ({ templateRef: "tpl_mh", version: 1, product: "DENTAL", orgRef: "org_1", kind: "MEDICAL_HISTORY", title: { en: "Medical history", ar: "التاريخ المرضي" }, status: "DRAFT", authoredBy: "PROVIDER",
  fields: [{ id: "allergies", kind: "YES_NO", label: { en: "Any allergies?", ar: "هل لديك حساسية؟" }, required: true }, { id: "meds", kind: "MULTI_CHOICE", label: { en: "Medicines", ar: "الأدوية" }, options: [{ value: "aspirin", en: "Aspirin", ar: "أسبرين" }, { value: "warfarin", en: "Warfarin", ar: "وارفارين" }] }, { id: "notes", kind: "LONG_TEXT", label: { en: "Notes", ar: "ملاحظات" } }, { id: "sign", kind: "SIGNATURE", label: { en: "Signature", ar: "التوقيع" } }], ...x });
test("S03: templates are checked like the contract type; a signed form needs a legal-review reference to publish; drafts cannot be filled; versions are new drafts", () => {
  assert.throws(() => checkTemplate(tpl({ title: { en: "x", ar: "" } })), /Arabic/);
  assert.throws(() => checkTemplate(tpl({ fields: [{ id: "Bad Id", kind: "TEXT", label: { en: "a", ar: "ب" } }] })), /lower-case/);
  assert.throws(() => checkTemplate(tpl({ kind: "CONSENT", requiresSignature: false })), /consent form collects a signature/);
  assert.throws(() => publishTemplate(tpl({ requiresSignature: true }), { by: "dr_1", at: T0 }), (e: any) => e.code === "LEGAL_REVIEW_REQUIRED");
  assert.throws(() => submitForm(tpl(), { submissionId: "s0", patientRef: "pt_1", channel: "KIOSK", answers: { allergies: false }, at: T0 }), (e: any) => e.code === "TEMPLATE_NOT_PUBLISHED");
  const pub = publishTemplate(tpl({ requiresSignature: true }), { by: "dr_1", at: T0, legalReviewRef: "LR-2027-01" }); assert.equal(pub.status, "PUBLISHED");
  const v2 = nextVersion(pub, { title: { en: "Medical history (2027)", ar: "التاريخ المرضي ٢٠٢٧" } }); assert.equal(v2.version, 2); assert.equal(v2.status, "DRAFT"); assert.equal(v2.legalReviewRef, undefined);
  assert.notEqual(templateDigest(pub), templateDigest(v2));
  assert.equal(retireTemplate(pub).status, "RETIRED");
  const s = schema("types/form-template.schema.json"); assert.deepEqual([...FORM_KINDS].sort(), [...s.properties.kind.enum].sort()); assert.deepEqual([...FIELD_KINDS].sort(), [...s.properties.fields.items.properties.kind.enum].sort());
  assert.deepEqual([...FORM_CHANNELS].sort(), [...schema("types/form-submission.schema.json").properties.channel.enum].sort());
});
test("S03: answers are checked, signed by the patient or a guardian for a minor, digested; changes since last time are listed; the event carries no answers", () => {
  const pub = publishTemplate(tpl({ requiresSignature: true }), { by: "dr_1", at: T0, legalReviewRef: "LR-2027-01" });
  const sig = { by: "PATIENT" as const, signerName: "Synthetic Patient", data: "drawn-signature-bytes" };
  assert.throws(() => submitForm(pub, { submissionId: "s1", patientRef: "pt_1", channel: "PATIENT_APP", answers: {}, at: T0, signature: sig }), (e: any) => e.code === "ANSWER_REQUIRED");
  assert.throws(() => submitForm(pub, { submissionId: "s1", patientRef: "pt_1", channel: "PATIENT_APP", answers: { allergies: "yes" }, at: T0, signature: sig }), /does not fit/);
  assert.throws(() => submitForm(pub, { submissionId: "s1", patientRef: "pt_1", channel: "PATIENT_APP", answers: { allergies: true, meds: ["ibuprofen"] }, at: T0, signature: sig }), /does not fit/);
  assert.throws(() => submitForm(pub, { submissionId: "s1", patientRef: "pt_1", channel: "PATIENT_APP", answers: { allergies: true, extra: 1 }, at: T0, signature: sig }), /unknown field/);
  assert.throws(() => submitForm(pub, { submissionId: "s1", patientRef: "pt_1", channel: "PATIENT_APP", answers: { allergies: true }, at: T0 }), (e: any) => e.code === "SIGNATURE_REQUIRED");
  assert.throws(() => submitForm(pub, { submissionId: "s1", patientRef: "pt_1", channel: "PATIENT_APP", answers: { allergies: true }, at: T0, signature: sig, patientIsMinor: true }), (e: any) => e.code === "GUARDIAN_REQUIRED");
  const s1 = submitForm(pub, { submissionId: "s1", patientRef: "pt_1", channel: "PATIENT_APP", answers: { allergies: false, meds: ["warfarin", "aspirin"] }, at: T0, signature: sig });
  assert.deepEqual(s1.answers.meds, ["aspirin", "warfarin"]); assert.equal(s1.answersSha256, answersDigest(s1.answers)); assert.match(s1.signature!.sha256, /^[a-f0-9]{64}$/); assert.equal(s1.signature!.templateSha256, templateDigest(pub));
  const s2 = submitForm(pub, { submissionId: "s2", patientRef: "pt_1", channel: "KIOSK", answers: { allergies: true, meds: ["aspirin", "warfarin"], notes: "penicillin" }, at: T0, signature: sig, previous: s1 });
  assert.equal(s2.supersedes, "s1"); assert.deepEqual(diffAnswers(s1.answers, s2.answers).map((d) => d.field), ["allergies", "notes"]);
  const d = formSubmittedData(pub, s2); valid("FormSubmitted", d);
  assert.ok(!JSON.stringify(d).includes("penicillin"), "answers never leave in the event");
  assert.throws(() => submitForm(pub, { submissionId: "s3", patientRef: "pt_2", channel: "STAFF", answers: { allergies: true }, at: T0, signature: sig, previous: s1 }), /another patient/);
});

// ---------------------------------------------------------------------------------------------------------------- S05 instalments
test("S05: a balance splits into exact whole instalments; paid, due, overdue and grace from what was paid; nothing is charged", () => {
  const p = makeInstalmentPlan({ planRef: "ip_1", invoiceRef: "inv_1", currency: "EGP", totalMinor: 3_000_001, depositMinor: 1, count: 12, frequency: "MONTHLY", firstDueDate: "2027-01-31", graceDays: 5 });
  assert.equal(p.instalments.reduce((s, x) => s + x.amountMinor, 0) + 1, 3_000_001); assert.equal(p.instalments[0]!.amountMinor, 250_000);
  assert.deepEqual(p.instalments.slice(0, 3).map((x) => x.dueDate), ["2027-01-31", "2027-02-28", "2027-03-31"], "end of month kept");
  const st = instalmentStatus(p, 1 + 250_000 + 100_000, "2027-03-10");
  assert.deepEqual(st.rows.slice(0, 3).map((r) => r.status), ["PAID", "OVERDUE", "UPCOMING"]); assert.equal(st.overdueMinor, 150_000); assert.equal(st.nextDue!.n, 2);
  assert.equal(instalmentStatus(p, 1 + 250_000, "2027-03-02").rows[1]!.status, "DUE", "inside the grace days");
  assert.equal(instalmentStatus(p, 3_000_001, "2028-01-01").settled, true);
  assert.throws(() => makeInstalmentPlan({ planRef: "x", invoiceRef: "y", currency: "EGP", totalMinor: 100, depositMinor: 100, count: 2, frequency: "WEEKLY", firstDueDate: "2027-01-01" }), /deposit/);
});

// ---------------------------------------------------------------------------------------------------------------- S09 reporting
test("S09: KPIs carry their numerator and denominator per group; zero denominator is no data; CSV escapes formulas", () => {
  const f = (x: Partial<VisitFact>): VisitFact => ({ branchRef: "b1", providerRef: "dr1", day: "2027-03-01", state: "COMPLETED", bookedMinutes: 30, chargedMinor: 10000, collectedMinor: 10000, ...x });
  const facts = [f({}), f({ providerRef: "dr2", chargedMinor: 30000, collectedMinor: 15000, waitMinutes: 10 }), f({ state: "NO_SHOW", chargedMinor: 0, collectedMinor: 0 }), f({ state: "CANCELLED", chargedMinor: 0, collectedMinor: 0 }), f({ branchRef: "b2", state: "NO_SHOW", chargedMinor: 0, collectedMinor: 0 })];
  const k = computeKpis(facts, [{ branchRef: "b1", day: "2027-03-01", openMinutes: 240 }, { branchRef: "b2", day: "2027-03-01", openMinutes: 0 }], "branchRef");
  const v = (id: string, g: string) => k.find((x) => x.id === id && x.group === g)!;
  assert.deepEqual([v("utilisation", "b1").numerator, v("utilisation", "b1").denominator, v("utilisation", "b1").value], [60, 240, 25]);
  assert.equal(v("no_show_rate", "b1").value, 33.33); assert.equal(v("cancellation_rate", "b1").value, 25); assert.equal(v("revenue_per_provider", "b1").value, 20000);
  assert.equal(v("collection_rate", "b1").value, 62.5); assert.equal(v("average_wait", "b1").value, 10); assert.equal(v("utilisation", "b2").value, null, "no open minutes: no data, not 0%");
  assert.equal(KPI_DEFINITIONS.length, 6);
  assert.equal(toCsv(["a", "b"], [["=HYPERLINK(\"x\")", 'say "hi", ok'], [null, -5]]), `a,b\r\n"'=HYPERLINK(""x"")","say ""hi"", ok"\r\n,-5\r\n`);
  assert.throws(() => toCsv(["a"], [["1", "2"]]), /one cell per column/);
});

// ---------------------------------------------------------------------------------------------------------------- S11 assets
test("S11: maintenance due states; a lapsed blocking calibration or open downtime blocks the machine's bookings", () => {
  const e: Equipment = { assetRef: "ct_1", orgRef: "org_1", branchRef: "b1", name: "CT scanner", category: "CT", resourceRefs: ["room_ct"], schedules: [{ kind: "SERVICE", everyDays: 90, lastDoneOn: "2027-01-01", warnDays: 14 }, { kind: "CALIBRATION", everyDays: 30, lastDoneOn: "2027-02-01", blocksWhenLapsed: true }] };
  checkEquipment(e);
  assert.deepEqual(maintenanceDue(e, "2027-03-02").map((m) => [m.kind, m.nextDue, m.state, m.blocks]), [["SERVICE", "2027-04-01", "OK", false], ["CALIBRATION", "2027-03-03", "DUE_SOON", false]]);
  assert.equal(maintenanceDue(e, "2027-03-18")[0]!.state, "DUE_SOON"); assert.equal(maintenanceDue(e, "2027-04-02")[0]!.state, "OVERDUE");
  const win = { from: "2027-03-05T00:00:00.000Z", to: "2027-03-06T00:00:00.000Z" };
  assert.deepEqual(blockingIntervals(e, [], { ...win, today: "2027-03-05" }), [{ startsAt: win.from, endsAt: win.to }], "lapsed calibration blocks the whole window");
  const fixed = recordMaintenance(e, "CALIBRATION", "2027-03-04", "2027-03-05"); assert.deepEqual(blockingIntervals(fixed, [], { ...win, today: "2027-03-05" }), []);
  assert.throws(() => recordMaintenance(e, "CALIBRATION", "2027-03-09", "2027-03-05"), /today or earlier/);
  const d = openDowntime({ downtimeId: "dt1", assetRef: "ct_1", startsAt: "2027-03-05T10:00:00.000Z", reason: "tube error", recordedBy: "u1" }, []);
  assert.throws(() => openDowntime({ ...d, downtimeId: "dt2" }, [d]), (x: any) => x.code === "ALREADY_DOWN");
  assert.deepEqual(blockingIntervals(fixed, [d], { ...win, today: "2027-03-05" }), [{ startsAt: "2027-03-05T10:00:00.000Z", endsAt: win.to }]);
  const closed = closeDowntime(d, "2027-03-05T12:00:00.000Z"); assert.deepEqual(blockingIntervals(fixed, [closed], { ...win, today: "2027-03-05" }), [{ startsAt: "2027-03-05T10:00:00.000Z", endsAt: "2027-03-05T12:00:00.000Z" }]);
  assert.throws(() => checkEquipment({ ...e, schedules: [e.schedules[0]!, e.schedules[0]!] }), /one schedule per kind/);
});

// ---------------------------------------------------------------------------------------------------------------- S21 referrals
test("S21: referral lifecycle; the referrer sees status and released results only, through a consented, expiring, revocable link", () => {
  let r = receiveReferral({ referralId: "ref_1", orgRef: "org_1", patientRef: "pt_1", referrerRef: "gp_9", reason: "lower back pain, rule out disc", at: T0 });
  assert.throws(() => moveReferral(r, "SEEN", { at: T0, by: "u1" }), /cannot go/);
  assert.throws(() => moveReferral(r, "DECLINED", { at: T0, by: "u1" }), (e: any) => e.code === "REASON_REQUIRED");
  r = moveReferral(r, "ACCEPTED", { at: T0, by: "u1", note: "internal note" }); r = moveReferral(r, "SCHEDULED", { at: T0, by: "u1", scheduledFor: "2027-03-04T08:00:00.000Z" });
  assert.throws(() => releaseResult(r, { resultRef: "rep_1", title: "MRI lumbar", at: T0, by: "dr" }), /after the patient was seen/);
  r = moveReferral(r, "SEEN", { at: T0, by: "u1" }); r = releaseResult(r, { resultRef: "rep_1", title: "MRI lumbar", at: T0, by: "dr" }); assert.equal(r.state, "RESULT_RELEASED");
  assert.equal(releaseResult(r, { resultRef: "rep_1", title: "MRI lumbar", at: T0, by: "dr" }), r, "same result once");
  const view = referrerView(r); assert.equal(view.results.length, 1); assert.ok(!JSON.stringify(view).includes("internal note"), "staff notes never reach the referrer");
  const secret = "s".repeat(40);
  assert.throws(() => issueReferrerLink(r, { linkId: "l1", secret, days: 30, now: T0, consentRef: "" }), (e: any) => e.code === "CONSENT_REQUIRED");
  const l = issueReferrerLink(r, { linkId: "l1", secret, days: 30, now: T0, consentRef: "cons_1" });
  assert.equal(openReferrerLink(l, secret, T0).linkId, "l1"); assert.ok(!JSON.stringify(l).includes(secret), "only the hash is stored");
  for (const [link, s, now] of [[l, "x".repeat(40), T0], [l, secret, "2027-04-01T00:00:00.000Z"], [revokeReferrerLink(l, T0), secret, T0], [undefined, secret, T0]] as const) assert.throws(() => openReferrerLink(link as never, s, now), (e: any) => e.code === "LINK_NOT_ACTIVE");
});

// ---------------------------------------------------------------------------------------------------------------- S23 queue and self check-in
test("S23: one queue core for Dental and Radiology: rank, aging, transitions, board without patient data; QR self check-in tokens", () => {
  const tk = (id: string, seq: number, priority: string, joinedAt: string, state = "WAITING") => ({ id, seq, priority, joinedAt, state }) as any;
  const now = "2027-03-01T09:00:00.000Z";
  const t = [tk("a", 1, "ROUTINE", "2027-03-01T08:00:00.000Z"), tk("b", 2, "URGENT", "2027-03-01T08:50:00.000Z"), tk("c", 3, "EMERGENCY", "2027-03-01T08:59:00.000Z"), tk("d", 4, "ROUTINE", "2027-03-01T08:55:00.000Z"), tk("e", 5, "ROUTINE", "2027-03-01T08:40:00.000Z", "CALLED")];
  assert.deepEqual(rankWaiting(DENTAL_QUEUE, t, now).map((x) => x.id), ["c", "a", "b", "d"], "a waited 60 minutes and ranks as urgent, ahead of b by arrival");
  assert.equal(queuePosition(DENTAL_QUEUE, t, "d", now), 4); assert.equal(queuePosition(DENTAL_QUEUE, t, "e", now), null);
  assert.equal(effectiveRank(RADIOLOGY_QUEUE, "ROUTINE", 45 * 60_000), 1); assert.throws(() => effectiveRank(RADIOLOGY_QUEUE, "EMERGENCY" as never, 0), /priority must be/);
  assert.equal(queueNext("CALLED", "release"), "WAITING"); assert.throws(() => queueNext("DONE", "start"), (e: any) => e.code === "INVALID_TRANSITION");
  const b = queueBoard(DENTAL_QUEUE, t, { now, prefix: () => "D", avgMinutes: averageMinutes([10, 20, -1], 15) });
  assert.deepEqual(b.waiting.map((x) => [x.label, x.position, x.estimatedWaitMinutes]), [["D-003", 1, 0], ["D-001", 2, 15], ["D-002", 3, 30], ["D-004", 4, 45]]);
  assert.ok(!JSON.stringify(b).includes("patient")); assert.equal(ticketLabel("mri", 12), "M-012"); assert.equal(averageMinutes([], 20), 20);
  const key = "k".repeat(32);
  const tok = checkinToken(key, { orgRef: "org_1", branchRef: "b1", visitRef: "appt_7", expiresAt: "2027-03-01T10:00:00.000Z" });
  assert.deepEqual(readCheckinToken(key, tok, { orgRef: "org_1", branchRef: "b1", now }), { visitRef: "appt_7" });
  assert.throws(() => readCheckinToken(key, tok, { orgRef: "org_1", branchRef: "b2", now }), /another place/);
  assert.throws(() => readCheckinToken(key, tok, { orgRef: "org_1", branchRef: "b1", now: "2027-03-01T10:00:01.000Z" }), (e: any) => e.code === "CHECKIN_EXPIRED");
  assert.throws(() => readCheckinToken("x".repeat(32), tok, { orgRef: "org_1", branchRef: "b1", now }), (e: any) => e.code === "CHECKIN_INVALID");
  assert.throws(() => readCheckinToken(key, tok.slice(0, -2) + "AA", { orgRef: "org_1", branchRef: "b1", now }), (e: any) => e.code === "CHECKIN_INVALID");
  assert.throws(() => checkinToken("short", { orgRef: "o", branchRef: "b", visitRef: "v", expiresAt: now }), /32 characters/);
});
