// S06 insurance (engines insuranceCore): MANUAL and MOCK payers only (REAL refused), contracted prices (no price is never zero), patient share, eligibility,
// pre-authorisation, claim lifecycle with the engine's rules (submit once, decision per item, remittance never above approval, resubmission), denial tracking.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ins" }); });
after(async () => { await w.close(); });
const adm = () => who.admin(S.orgId), rec = () => who.reception(S.orgId), fin = () => ({ ...who.admin(S.orgId), permissions: [...who.admin(S.orgId).permissions, "radiology.finance.view"] });
const plan = { planRef: "gold", name: "Gold", coverageBps: 8000, copayMinor: 5000, preauthRequired: [] as string[] };

test("registry: a REAL payer is refused; prices by plan beat the payer list; the patient share is exact; no contracted price is never zero", async () => {
  await rejectsCode(w.app.upsertPayer(adm(), { payerRef: "realco", name: "Real", mode: "REAL", currency: "EGP", plans: [] }), "INSURANCE_REAL_PAYER_REFUSED");
  await w.app.upsertPayer(adm(), { payerRef: "mockco", name: "Mock Insurer (synthetic)", mode: "MOCK", currency: "EGP", plans: [{ ...plan, preauthRequired: [S.ctService] }] });
  await w.app.setPriceList(adm(), "mockco", { currency: "EGP", entries: [{ serviceRef: S.ctService, priceMinor: 100000, validFrom: "2026-01-01" }] });
  await w.app.setPriceList(adm(), "mockco", { planRef: "gold", currency: "EGP", entries: [{ serviceRef: S.ctService, priceMinor: 90000, validFrom: "2026-01-01" }] });
  const q = await w.app.insuranceQuote(rec(), { payerRef: "mockco", planRef: "gold", serviceId: S.ctService });
  assert.equal(q.priceMinor, 90000); assert.equal(q.source, "PLAN"); assert.equal(q.payerMinor + q.patientMinor, 90000); assert.equal(q.preauthRequired, true);
  await rejectsCode(w.app.insuranceQuote(rec(), { payerRef: "mockco", serviceId: S.usService }), "NO_CONTRACTED_PRICE");
});

test("MOCK flow: eligibility, pre-authorisation, claim checked, submitted once, adjudicated by the mock payer, remitted (never more than approved); events recorded", async () => {
  const el = await w.app.checkEligibility(rec(), { patientKey: S.patientKey, payerRef: "mockco", planRef: "gold", memberRef: "M-12344", validUntil: "2027-12-31" });
  assert.equal(el.status, "ELIGIBLE");
  const draft = await w.app.createClaim(rec(), { patientKey: S.patientKey, payerRef: "mockco", planRef: "gold", memberRef: "M-12344", idempotencyKey: "claim-ct-0001", items: [{ serviceRef: S.ctService, quantity: 1, amountMinor: 90000 }] });
  assert.equal(draft.claim.status, "DRAFT"); assert.ok(draft.check!.problems.some((x: any) => x.kind === "PREAUTH_MISSING"), "the advisory check names the missing pre-authorisation");
  assert.equal((await w.app.createClaim(rec(), { patientKey: S.patientKey, payerRef: "mockco", idempotencyKey: "claim-ct-0001", items: [] })).replayed, true, "idempotent");
  const pa = await w.app.createPreauth(rec(), { patientKey: S.patientKey, payerRef: "mockco", planRef: "gold", memberRef: "M-12344", items: [{ serviceRef: S.ctService, quantity: 1, amountMinor: 90000 }] });
  await w.app.movePreauthorisation(rec(), pa.preauthId, { to: "SUBMITTED" });
  assert.equal((await w.app.movePreauthorisation(rec(), pa.preauthId, { to: "APPROVED", payerReference: "PA-777", approvedMinor: [90000], validUntil: "2027-06-30" })).status, "APPROVED");
  const id = draft.claim.claimId;
  assert.equal((await w.app.claimAction(rec(), id, "submit")).claim.status, "SUBMITTED");
  assert.equal((await w.app.claimAction(rec(), id, "submit")).claim.history.length, 2, "a second submit is a no-op");
  const adj = await w.app.claimAction(rec(), id, "adjudicate"); assert.equal(adj.claim.status, "APPROVED"); assert.equal(adj.claim.approvedMinor, 90000);
  await rejectsCode(w.app.claimAction(rec(), id, "remit", { paidMinor: 95000, remittanceRef: "RM-1" }), "INSURANCE_OVERPAYMENT");
  assert.equal((await w.app.claimAction(rec(), id, "remit", { paidMinor: 85000, remittanceRef: "RM-1" })).claim.status, "APPROVED", "a short payment is never PAID");
  assert.equal((await w.app.claimAction(rec(), id, "remit", { paidMinor: 5000, remittanceRef: "RM-2" })).claim.status, "PAID");
  const ev = (await w.db.system((c) => c.query("select count(*)::int n from outbox where org_id=$1 and event->>'name'='InsuranceClaimStateChanged'", [S.orgId]))).rows[0].n; assert.ok(ev >= 6);
});

// V4.3 section 35: a settlement that dies part way (audit write fails, or the connection is killed under it) leaves nothing behind
test("settlement survives an audit failure and process termination: nothing is recorded, then it settles once", async () => {
  const made = await w.app.createClaim(rec(), { patientKey: S.patientKey, payerRef: "mockco", planRef: "gold", memberRef: "M-35123", idempotencyKey: "claim-s35-0001", items: [{ serviceRef: S.ctService, quantity: 1, amountMinor: 90000 }] });
  const id = made.claim.claimId;
  await w.app.claimAction(rec(), id, "submit");
  const approved = (await w.app.claimAction(rec(), id, "adjudicate")).claim;
  const remit = () => w.app.claimAction(rec(), id, "remit", { paidMinor: approved.approvedMinor, remittanceRef: "RM-35" });
  const stored = async () => (await w.db.system(async (c) => (await c.query("select status, data from insurance_claims where org_id=$1 and id=$2", [S.orgId, id])).rows[0]))!;
  const drop = () => w.db.system(async (c) => { await c.query("drop trigger if exists s35_break on audit_log"); await c.query("drop function if exists s35_break()"); });
  try {
    for (const statement of ["raise exception 'audit store down'", "perform pg_terminate_backend(pg_backend_pid())"]) {
      await drop();
      await w.db.system(async (c) => {
        await c.query(`create function s35_break() returns trigger language plpgsql security definer as $$ begin if new.action = 'CLAIM_REMIT' then ${statement}; end if; return new; end $$`);
        await c.query("create trigger s35_break before insert on audit_log for each row execute function s35_break()");
      });
      await assert.rejects(remit());
      const after = await stored();
      assert.equal(after.status, "APPROVED");
      assert.equal((after.data as { paidMinor?: number }).paidMinor ?? 0, 0);
    }
  } finally { await drop(); }
  assert.equal((await remit()).claim.status, "PAID");
  assert.equal((await stored()).status, "PAID");
});

test("MANUAL payer: rejection needs a code, a corrected claim is linked; denials are summarised; finance sees claims; switched off = FEATURE_DISABLED", async () => {
  await w.app.upsertPayer(adm(), { payerRef: "manualco", name: "Manual Insurer (synthetic)", mode: "MANUAL", currency: "EGP", plans: [plan] });
  await rejectsCode(w.app.checkEligibility(rec(), { patientKey: S.patientKey, payerRef: "manualco", planRef: "gold" }), "INSURANCE_MANUAL_ANSWER_REQUIRED");
  const c = await w.app.createClaim(rec(), { patientKey: S.patientKey, payerRef: "manualco", planRef: "gold", idempotencyKey: "claim-us-0001", items: [{ serviceRef: S.usService, quantity: 1, amountMinor: 40000 }] });
  await w.app.claimAction(rec(), c.claim.claimId, "submit");
  await rejectsCode(w.app.claimAction(rec(), c.claim.claimId, "adjudicate", { approvedMinor: [0] }), "INSURANCE_REJECTION_CODE_REQUIRED");
  assert.equal((await w.app.claimAction(rec(), c.claim.claimId, "adjudicate", { approvedMinor: [0], rejectionCode: "NOT-COVERED" })).claim.status, "REJECTED");
  const filed = await w.app.fileAppeal(rec(), c.claim.claimId, { reason: "member was covered on the scan date" });
  await rejectsCode(w.app.fileAppeal(rec(), c.claim.claimId, { reason: "filed twice by mistake" }), "INVALID_TRANSITION");
  const appealsOpen = async () => (await w.app.insuranceQueues(fin())).summary.find((s) => s.name === "appealsOpen")!.count;
  assert.equal(await appealsOpen(), 1);
  await w.app.decideAppeal(rec(), filed.id, { outcome: "UPHELD" });
  await rejectsCode(w.app.decideAppeal(rec(), filed.id, { outcome: "UPHELD" }), "INVALID_TRANSITION");
  assert.equal(await appealsOpen(), 0);
  assert.equal((await w.app.claimAppeals(fin(), c.claim.claimId)).items.length, 1);
  const re = await w.app.claimAction(rec(), c.claim.claimId, "resubmit", { idempotencyKey: "claim-us-0001-r1" }); assert.ok(re.resubmitted!.claimId !== c.claim.claimId);
  const list = await w.app.listClaims(fin()); assert.ok(list.claims.length >= 3); assert.ok(list.denials);
  const q = await w.app.insuranceQueues(fin()); assert.equal(q.summary.length, 7); assert.ok(q.summary.some((s) => s.count > 0)); await rejectsCode(w.app.insuranceQueues(rec()), "FORBIDDEN");
  await rejectsCode(w.app.listClaims(rec()), "FORBIDDEN");
  await w.app.setConfig({ ...adm(), role: "KIORLY_ADMIN" }, "flags", { enabled: ["radiology.enabled", "radiology.marketplace"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" }, disabled: ["radiology.insurance_claims"] }, "off");
  await rejectsCode(w.app.createClaim(rec(), { patientKey: S.patientKey, payerRef: "manualco", idempotencyKey: "claim-us-0002", items: [] }), "FEATURE_DISABLED");
});
