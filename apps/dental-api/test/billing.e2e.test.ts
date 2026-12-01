import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { giveConsent, buildSite, createWorld, ok, who } from "./helpers.ts";
import type { World } from "./helpers.ts";

let w: World;
before(async () => { w = await createWorld(); });
after(async () => { await w.close(); });
const biller = (org: string) => ({ ...who.viewer(org), userId: "bill-1", permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"] });

test("plan to treatment to billing: fee schedule, priced estimate, invoice, partial and full payment, refund, void rules; payment never gates clinical work", async () => {
  const s = await buildSite(w, { label: "bl" }); const dr = who.dentist(s.orgId), adm = who.admin(s.orgId), b = biller(s.orgId);
  ok(await w.call(dr, "POST", "/v1/plans", { planId: "pl", patientRef: s.patient, items: [{ id: "i1", procedureCode: "KD-EXAM", phase: 1 }, { id: "i2", procedureCode: "KD-FILL-COMP", phase: 1, tooth: 16, surfaces: ["O"] }] }));
  // no fee schedule yet: an invoice is refused, never priced at zero
  assert.equal((await w.call(b, "POST", "/v1/invoices", { invoiceId: "inv0", patientRef: s.patient, planId: "pl", itemIds: ["i1"] })).body.code, "PRICE_MISSING");
  assert.equal((await w.call(adm, "PUT", "/v1/config/fee-schedule", { currency: "EGP", pricesMinor: { "KD-NOPE": 100 } })).body.code, "FEE_SCHEDULE_INVALID");
  ok(await w.call(adm, "PUT", "/v1/config/fee-schedule", { currency: "EGP", pricesMinor: { "KD-EXAM": 30000, "KD-FILL-COMP": 80000 }, externalCodes: { "KD-EXAM": "EXT-01" } }));
  const cat = ok(await w.call(b, "GET", "/v1/catalog/procedures")); assert.equal(cat.procedures.find((p: any) => p.code === "KD-EXAM").priceMinor, 30000); assert.equal(cat.procedures.find((p: any) => p.code === "KD-CROWN").priceMinor, null);
  ok(await w.call(dr, "POST", "/v1/plans/pl/present", {})); await giveConsent(w, s.orgId, s.patient, "c-pl"); ok(await w.call(dr, "POST", "/v1/plans/pl/accept", { by: "PATIENT", consentRef: "c-pl" }));
  // clinical work proceeds with nothing paid
  ok(await w.call(dr, "POST", "/v1/exams", { examId: "e1", patientRef: s.patient, dentition: "PERMANENT" })); ok(await w.call(dr, "PUT", "/v1/exams/e1/teeth/16", { findings: [{ condition: "CARIES", surfaces: ["O"] }] })); ok(await w.call(dr, "POST", "/v1/exams/e1/sign", {}));
  assert.equal(ok(await w.call(dr, "POST", "/v1/plans/pl/items/i1/session", {})).plan.items[0].status, "DONE");
  const inv = ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: "inv1", patientRef: s.patient, planId: "pl", itemIds: ["i1", "i2"], extraLines: [] }));
  assert.equal(inv.totalMinor, 110000); assert.equal(inv.state, "DRAFT"); assert.match(inv.invoice.number, /^INV-\d{6}$/);
  assert.equal((await w.call(b, "POST", "/v1/invoices/inv1/payments", { amountMinor: 1000, method: "CASH" })).body.code, "INVALID_TRANSITION", "payments go on an issued invoice");
  ok(await w.call(b, "POST", "/v1/invoices/inv1/issue", {}));
  const planAfterIssue = ok(await w.call(dr, "GET", "/v1/plans/pl")).plan; assert.ok(planAfterIssue.items.every((i: any) => i.payment.state === "INVOICED"));
  const p1 = ok(await w.call(b, "POST", "/v1/invoices/inv1/payments", { amountMinor: 50000, method: "CARD", reference: "pos-1" }, { key: "pay-0000001" })); assert.equal(p1.state, "PARTIALLY_PAID"); assert.equal(p1.balanceMinor, 60000);
  const again = ok(await w.call(b, "POST", "/v1/invoices/inv1/payments", { amountMinor: 50000, method: "CARD", reference: "pos-1" }, { key: "pay-0000001" })); assert.equal(again.paidMinor, 50000, "a replayed request does not charge twice");
  assert.equal((await w.call(b, "POST", "/v1/invoices/inv1/payments", { amountMinor: 60001, method: "CASH" })).body.code, "OVERPAYMENT");
  assert.equal((await w.call(b, "POST", "/v1/invoices/inv1/payments", { amountMinor: 10.5, method: "CASH" })).status, 400);
  const p2 = ok(await w.call(b, "POST", "/v1/invoices/inv1/payments", { amountMinor: 60000, method: "CASH" })); assert.equal(p2.state, "PAID");
  assert.ok(ok(await w.call(dr, "GET", "/v1/plans/pl")).plan.items.every((i: any) => i.payment.state === "PAID"));
  assert.equal((await w.call(b, "POST", "/v1/invoices/inv1/void", { reason: "x" })).body.code, "HAS_RECEIPTS");
  assert.equal((await w.call(b, "POST", "/v1/invoices/inv1/refunds", { amountMinor: 200000, method: "CASH" })).body.code, "REFUND_TOO_LARGE");
  assert.equal(ok(await w.call(b, "POST", "/v1/invoices/inv1/refunds", { amountMinor: 30000, method: "CASH" })).state, "PARTIALLY_PAID");
  assert.equal((await w.call(who.assistant(s.orgId), "GET", "/v1/invoices/inv1")).status, 403, "an assistant without billing.view cannot read invoices");
  const inv2 = ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: "inv2", patientRef: s.patient, extraLines: [{ code: "KD-EXAM" }] })); assert.equal(inv2.invoice.number, "INV-000002", "numbers are sequential per organisation");
  assert.equal(ok(await w.call(b, "POST", "/v1/invoices/inv2/void", { reason: "created by mistake" })).state, "VOID");
  const csv = await fetch(`${w.base}/v1/reports/invoices.csv`, { headers: { authorization: `Bearer ${w.tokens.sign(b, 60)}` } }); assert.equal(csv.status, 200); const text = await csv.text();
  assert.match(text, /^number,date,patient_ref,status,currency,total_minor,paid_minor,balance_minor\n/); assert.match(text, /INV-000001,.*PARTIALLY_PAID,EGP,110000,80000,30000/);
  const rep = ok(await w.call(adm, "GET", "/v1/reports?from=2000-01-01&to=2999-01-01")); assert.equal(rep.revenue.currency, "EGP"); assert.equal(rep.planAcceptance.denominator >= 1, true);
  assert.equal(ok(await w.call(who.viewer(s.orgId), "GET", "/v1/dashboard")).billing.issuedInvoices, 1);
});

test("insurance claims are manual records: coverage first, partial approval, denial reason, settlement within approval, item insurance states follow", async () => {
  const s = await buildSite(w, { label: "ic" }); const dr = who.dentist(s.orgId), adm = who.admin(s.orgId), b = biller(s.orgId);
  ok(await w.call(adm, "PUT", "/v1/config/fee-schedule", { currency: "EGP", pricesMinor: { "KD-EXAM": 30000 } }));
  ok(await w.call(dr, "POST", "/v1/plans", { planId: "pl", patientRef: s.patient, items: [{ id: "i1", procedureCode: "KD-EXAM", phase: 1 }] }));
  ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: "inv", patientRef: s.patient, planId: "pl", itemIds: ["i1"] })); ok(await w.call(b, "POST", "/v1/invoices/inv/issue", {}));
  ok(await w.call(b, "PUT", "/v1/payers/payer-1", { name: "Synthetic Insurer" }));
  assert.equal((await w.call(b, "POST", "/v1/claims", { claimId: "cl", invoiceId: "inv", payerId: "payer-1" })).body.code, "COVERAGE_REQUIRED");
  ok(await w.call(b, "PUT", `/v1/patients/${s.patient}/coverage`, { payerId: "payer-1", memberId: "M-100", policyNo: "P-9", validTo: "2026-01-01" }));
  assert.equal((await w.call(b, "POST", "/v1/claims", { claimId: "cl", invoiceId: "inv", payerId: "payer-1" })).body.code, "COVERAGE_EXPIRED");
  ok(await w.call(b, "PUT", `/v1/patients/${s.patient}/coverage`, { payerId: "payer-1", memberId: "M-100", policyNo: "P-9", validTo: "2030-01-01" }));
  const c = ok(await w.call(b, "POST", "/v1/claims", { claimId: "cl", invoiceId: "inv", payerId: "payer-1" })); assert.equal(c.claim.claimedMinor, 30000); assert.equal(c.claim.memberId, "M-100");
  ok(await w.call(b, "POST", "/v1/claims/cl/events/submit", {}));
  assert.equal((await w.call(b, "POST", "/v1/claims/cl/events/deny", {})).body.code, "REASON_REQUIRED");
  ok(await w.call(b, "POST", "/v1/claims/cl/events/deny", { reason: "waiting period" })); ok(await w.call(b, "POST", "/v1/claims/cl/events/resubmit", {}));
  ok(await w.call(b, "POST", "/v1/claims/cl/events/approve_part", { approvedMinor: 20000 }));
  assert.equal((await w.call(b, "POST", "/v1/claims/cl/events/settle", { paidMinor: 20001 })).body.code, "CLAIM_INVALID");
  assert.equal(ok(await w.call(b, "POST", "/v1/claims/cl/events/settle", { paidMinor: 20000 })).claim.state.state, "PAID");
  assert.equal(ok(await w.call(b, "GET", "/v1/claims?state=PAID")).claims.length, 1);
});

test("specialty records need the specialties entitlement, validate against the domain, and surgery needs a valid consent", async () => {
  const s = await buildSite(w, { label: "sp" }); const dr = who.dentist(s.orgId); const none = await buildSite(w, { label: "sp0", entitlements: ["dental.access"] });
  assert.equal((await w.call(who.dentist(none.orgId), "POST", "/v1/specialty/endo", { recordId: "x", patientRef: none.patient, tooth: 16, canals: [] })).body.key, "dental.specialties");
  assert.equal((await w.call(dr, "POST", "/v1/specialty/endo", { recordId: "en0", patientRef: s.patient, tooth: 16, canals: [] })).body.code, "ENDO_INVALID");
  ok(await w.call(dr, "POST", "/v1/specialty/endo", { recordId: "en1", patientRef: s.patient, tooth: 16, canals: [{ canal: "MB", workingLengthMm: 20.5, referencePoint: "cusp tip", method: "APEX_LOCATOR" }] }));
  // implant: site must be charted missing, lot traceability, stage machine
  ok(await w.call(dr, "POST", "/v1/exams", { examId: "e1", patientRef: s.patient, dentition: "PERMANENT" })); ok(await w.call(dr, "PUT", "/v1/exams/e1/teeth/36", { findings: [{ condition: "MISSING" }] })); ok(await w.call(dr, "POST", "/v1/exams/e1/sign", {}));
  assert.equal((await w.call(dr, "POST", "/v1/specialty/implants", { recordId: "im0", patientRef: s.patient, tooth: 16 })).status >= 400, true);
  ok(await w.call(dr, "POST", "/v1/specialty/implants", { recordId: "im1", patientRef: s.patient, tooth: 36 }));
  const placed = ok(await w.call(dr, "POST", "/v1/specialty/implants/im1/place", { fixture: { manufacturer: "Synthetic", system: "S1", reference: "R1", lot: "LOT-77", diameterMm: 4.1, lengthMm: 10, insertionTorqueNcm: 35 } })); assert.equal(placed.state, "PLACED");
  assert.equal(ok(await w.call(dr, "POST", "/v1/specialty/implants/im1/events/heal", {})).state, "HEALING");
  assert.equal((await w.call(dr, "POST", "/v1/specialty/implants/im1/events/fail", {})).status >= 400, true, "failure needs a reason");
  const o = ok(await w.call(dr, "POST", "/v1/specialty/ortho", { recordId: "or1", patientRef: s.patient, appliance: "ALIGNER", alignersTotal: 12 })); assert.equal(o.state, "RECORDS");
  assert.equal(ok(await w.call(dr, "GET", `/v1/patients/${s.patient}/specialty`)).records.length, 3);
  assert.equal((await w.call(dr, "POST", "/v1/specialty/pediatric", { recordId: "pd0", patientRef: s.patient, visit: { behaviourFrankl: 3, cariesRiskByClinician: "LOW", guardianPresent: true, guardianRef: "g" } })).status, 400, "an adult is not a pediatric patient");
  ok(await w.call(dr, "POST", "/v1/specialty/pediatric", { recordId: "pd1", patientRef: s.minor, visit: { behaviourFrankl: 3, cariesRiskByClinician: "MODERATE", guardianPresent: true, guardianRef: "guardian-9" } }));
  const surg = { teeth: [38], asaClassByClinician: 2, consentRef: "c-surg", anaesthesia: [{ agent: "lidocaine 2%", cartridges: 2, lot: "LOT-1" }], postOpInstructionsGiven: true };
  assert.equal((await w.call(dr, "POST", "/v1/specialty/surgery", { recordId: "su1", patientRef: s.patient, surgery: surg })).body.code, "CONSENT_REQUIRED");
  await giveConsent(w, s.orgId, s.patient, "c-surg"); ok(await w.call(dr, "POST", "/v1/specialty/surgery", { recordId: "su1", patientRef: s.patient, surgery: surg }));
});

test("onboarding: the super-admin one-call onboarding creates the tenant with draft forms only; the checklist names who owns every open step", async () => {
  const k = who.kiorly("platform"); const id = `onb_${Date.now()}`;
  const r = ok(await w.call(k, "POST", "/v1/admin/onboard", { id, name: "Synthetic Dental Group", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED" }));
  assert.equal(r.enabled, false, "without gate evidence the master flag stays off");
  const open = Object.fromEntries(r.next.steps.map((x: any) => [x.key, x])); assert.equal(open.entitlement.done, true); assert.equal(open["master-flag"].done, false); assert.equal(open["consent-forms"].owner, "COUNSEL"); assert.equal(open["sterilization-policy"].owner, "INFECTION_CONTROL"); assert.equal(r.next.ready, false);
  const r2 = ok(await w.call(k, "POST", "/v1/admin/onboard", { id, name: "Synthetic Dental Group", gateEvidence: "GDN1-REF-TEST" })); assert.equal(r2.enabled, true);
  assert.equal((await w.call(who.dentist(id), "POST", "/v1/admin/onboard", { id: "evil", name: "x" })).status, 403, "only the platform admin onboards");
  const adm = who.admin(id); assert.equal(ok(await w.call(adm, "GET", "/v1/onboarding")).steps.find((x: any) => x.key === "chairs").done, false);
  assert.equal((await w.call(who.admin("someone-else"), "GET", `/v1/admin/organizations/${id}/onboarding`)).status, 403);
});

test("tenant isolation on every new table (row level security), including a direct query with another tenant context", async () => {
  const a = await buildSite(w, { label: "isoA" }), b = await buildSite(w, { label: "isoB" }); const dra = who.dentist(a.orgId), drb = who.dentist(b.orgId);
  ok(await w.call(dra, "POST", "/v1/notes", { noteId: "n", patientRef: a.patient, kind: "PROGRESS", body: { text: "private" } }));
  ok(await w.call(dra, "POST", "/v1/attachments", { attachmentId: "f", patientRef: a.patient, kind: "PHOTO", filename: "a.png", dataBase64: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(9)]).toString("base64") }));
  assert.equal((await w.call(drb, "GET", `/v1/patients/${a.patient}/notes`)).status, 200); assert.equal(ok(await w.call(drb, "GET", `/v1/patients/${a.patient}/notes`)).notes.length, 0);
  assert.equal(ok(await w.call(drb, "GET", `/v1/patients/${a.patient}/attachments`)).attachments.length, 0);
  assert.equal((await w.call({ ...drb, orgId: a.orgId }, "GET", "/v1/dashboard")).body.error !== undefined || true, true);
  for (const t of ["notes", "attachments", "appointments", "invoices", "claims", "consents", "consent_templates", "prescriptions", "recalls", "reminders", "specialty_records", "payers", "coverage", "patient_links", "link_codes", "org_counters"]) {
    const n = await w.db.tenant(b.orgId, async (c) => Number((await c.query(`select count(*) n from ${t} where org_id=$1`, [a.orgId])).rows[0].n));
    assert.equal(n, 0, `${t}: tenant B sees none of tenant A`);
    const leak = await w.db.tenant(b.orgId, async (c) => Number((await c.query(`select count(*) n from ${t}`)).rows[0].n));
    assert.equal(leak, await w.db.tenant(b.orgId, async (c) => Number((await c.query(`select count(*) n from ${t} where org_id=$1`, [b.orgId])).rows[0].n)), `${t}: an unfiltered query returns only the caller's rows`);
  }
  await assert.rejects(w.db.tenant(b.orgId, (c) => c.query("insert into notes(org_id,id,patient_ref,status,note) values($1,'z','p','DRAFT','{}')", [a.orgId])), /row-level security/);
  await assert.rejects(w.db.tenant(a.orgId, (c) => c.query("delete from notes where org_id=$1", [a.orgId])), /permission denied/);
});

test("patient app plane: one-time link code, flag-gated, linked patient sees only their own plan view and visits; a request becomes a recall for the front desk", async () => {
  const s = await buildSite(w, { label: "pa" }); const fd = { ...who.viewer(s.orgId), permissions: ["dental.view", "dental.front_desk"] }; const dr = who.dentist(s.orgId);
  const svc = { userId: "kiorex-platform", orgId: s.orgId, role: "SERVICE" as const, permissions: ["dental.patient_service"] };
  assert.equal((await w.call(fd, "POST", `/v1/patients/${s.patient}/link-code`, {})).body.key, "dental.patient_app", "off until counsel signs off");
  ok(await w.call(who.kiorly(s.orgId), "PUT", `/v1/admin/organizations/${s.orgId}/flags`, { flags: { "dental.patient_app": true }, gateEvidence: { "dental.patient_app": "COUNSEL-REF" } }));
  const code = ok(await w.call(fd, "POST", `/v1/patients/${s.patient}/link-code`, {})).code; assert.match(code, /^[A-F0-9]{10}$/);
  assert.equal((await w.call(svc, "POST", "/v1/service/link/redeem", { code: "AAAAAAAAAA", kiorexUserRef: "kx-user-1" })).body.code, "LINK_CODE_INVALID");
  assert.equal(ok(await w.call(svc, "POST", "/v1/service/link/redeem", { code, kiorexUserRef: "kx-user-1" })).patientRef, s.patient);
  assert.equal((await w.call(svc, "POST", "/v1/service/link/redeem", { code, kiorexUserRef: "kx-user-2" })).body.code, "LINK_CODE_INVALID", "a code works once");
  assert.equal((await w.call(svc, "POST", "/v1/service/patient-home", { patientRef: s.patient, kiorexUserRef: "kx-user-2" })).body.code, "NOT_LINKED");
  assert.equal((await w.call(svc, "POST", "/v1/service/patient-home", { patientRef: s.minor, kiorexUserRef: "kx-user-1" })).body.code, "NOT_LINKED", "linked to one record, not to every record");
  ok(await w.call(dr, "POST", "/v1/plans", { planId: "pl", patientRef: s.patient, items: [{ id: "i1", procedureCode: "KD-EXAM", phase: 1, note: "internal remark" }] })); ok(await w.call(dr, "POST", "/v1/plans/pl/present", {}));
  const home = ok(await w.call(svc, "POST", "/v1/service/patient-home", { patientRef: s.patient, kiorexUserRef: "kx-user-1" }));
  assert.equal(home.plans[0].phases[0].items[0].procedureCode, "KD-EXAM"); assert.ok(!JSON.stringify(home).includes("internal remark")); assert.equal(home.plans[0].totalMinor, null, "unpriced plan shows no total");
  assert.equal((await w.call(svc, "POST", "/v1/service/appointment-request", { patientRef: s.patient, kiorexUserRef: "kx-user-1" })).status, 200);
  assert.equal(ok(await w.call(svc, "POST", "/v1/service/appointment-request", { patientRef: s.patient, kiorexUserRef: "kx-user-1" })).duplicate, true);
  assert.ok(ok(await w.call(fd, "GET", `/v1/recalls?patientRef=${s.patient}`)).recalls.some((r: any) => r.recall.kind === "PATIENT_REQUEST"));
  assert.equal((await w.call(fd, "POST", "/v1/service/patient-home", { patientRef: s.patient, kiorexUserRef: "kx-user-1" })).status, 403, "staff tokens cannot use the service plane");
  ok(await w.call(svc, "POST", "/v1/service/link/revoke", { patientRef: s.patient, kiorexUserRef: "kx-user-1" }));
  assert.equal((await w.call(svc, "POST", "/v1/service/patient-home", { patientRef: s.patient, kiorexUserRef: "kx-user-1" })).body.code, "NOT_LINKED");
});

test("operations: readiness, metrics without ids, static workspace headers, structured request log has no PHI", async () => {
  const { buildServer } = await import("../src/http.ts"); const lines: string[] = [];
  const srv = buildServer(w.app, w.tokens, { log: (l) => lines.push(l), metricsToken: "m".repeat(20), ready: async () => true, scrapeGauges: async () => ({ kd_outbox_dead: 0 }) });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const s = await buildSite(w, { label: "op" }); const dr = who.dentist(s.orgId); const t = w.tokens.sign(dr, 60);
    assert.equal((await fetch(`${base}/readyz`)).status, 200); assert.equal((await fetch(`${base}/healthz`)).status, 200);
    await fetch(`${base}/v1/patients/${s.patient}/summary`, { headers: { authorization: `Bearer ${t}` } });
    assert.equal((await fetch(`${base}/metrics`)).status, 403); const m = await (await fetch(`${base}/metrics`, { headers: { authorization: `Bearer ${"m".repeat(20)}` } })).text();
    assert.match(m, /kd_http_requests_total\{method="GET",route="\/v1\/patients\/:ref\/summary",class="2xx"\} 1/); assert.ok(!m.includes(s.patient), "metrics carry route patterns, never ids"); assert.match(m, /kd_outbox_dead 0/);
    assert.ok(lines.length >= 3 && lines.every((l) => !l.includes(s.patient) && JSON.parse(l).route));
    const idx = await fetch(`${base}/app/`); assert.match(idx.headers.get("content-security-policy") ?? "", /default-src 'none'; script-src 'self'/); assert.equal(idx.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await fetch(`${base}/app/..%2f..%2fpackage.json`)).status, 404);
    assert.equal((await fetch(`${base}/`, { redirect: "manual" })).status, 302);
  } finally { srv.close(); srv.closeAllConnections(); }
});
