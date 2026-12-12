import { randomUUID } from "node:crypto";
import { APPEALABLE, workQueues } from "./insurance-queues.ts";
import { insuranceCore } from "@kiorly/engines";
import { DomainError } from "@kiorly/radiology-domain";
import { VERTICAL_AGGREGATES, emitOutboxEvent } from "@kiorly/vertical-framework";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { requireFeature, flagOn } from "./pacs-integration.ts";
import { contractPort, verticalRoutedWhen, FLAG_VERTICAL_EVENTS } from "./wire.ts";

/**
 * S06 insurance (Radiology side) on @kiorly/engines `insuranceCore`: payer and plan registry, contracted price lists (plan beats payer; no price is never
 * zero), eligibility (MANUAL entry or deterministic MOCK), pre-authorisation, the claim lifecycle (draft, submit once, review, payer decision per item,
 * remittance, cancel, corrected resubmission), patient share, and denial tracking. Payers are MANUAL or MOCK only: a REAL payer is refused until sandbox
 * evidence exists. The claim rules are the engine's own (its ClaimBook, loaded with one stored claim per call); this file is storage and permissions.
 * InsuranceClaimStateChanged (contracts 1.56.0) goes to the local outbox. radiology.insurance_claims ON by default.
 */
const FLAG = "radiology.insurance_claims";
type Claim = insuranceCore.InsuranceClaim; type Preauth = insuranceCore.Preauthorisation;
const conv = (e: unknown): never => { const code = (e as { code?: string }).code; throw new DomainError(code && /^[A-Z_]+$/.test(code) ? code : "INVALID_INPUT", (e as Error).message); };
const tryE = <T>(f: () => T): T => { try { return f(); } catch (e) { return conv(e); } };
/** The engine's claim book holding one stored claim (its rules decide every move). */
const bookWith = (c: Claim) => { const b = new insuranceCore.ClaimBook(); (b as unknown as { put(x: Claim): Claim }).put(c); return b; };

export function insuranceApi(d: Deps) {
  const { db } = d;
  async function registry(c: Tx, orgId: string) {
    const reg = new insuranceCore.PayerRegistry();
    for (const r of (await c.query("select * from insurance_payers where org_id=$1", [orgId])).rows) reg.addPayer({ orgRef: orgId, payerRef: r.payer_ref, name: r.name, mode: r.mode, currency: r.currency, plans: r.plans, active: r.active });
    for (const l of (await c.query("select * from insurance_price_lists where org_id=$1", [orgId])).rows) reg.setPriceList({ orgRef: orgId, payerRef: l.payer_ref, ...(l.plan_ref ? { planRef: l.plan_ref } : {}), currency: l.currency, entries: l.entries });
    return reg;
  }
  const emitClaim = async (c: Tx, orgId: string, stage: "PREAUTHORISATION" | "CLAIM", r: Claim | Preauth, at: string) => stage === "PREAUTHORISATION" && r.status === "EXPIRED" ? undefined : // EXPIRED is not a status of the event
    emitOutboxEvent(c, { eventId: randomUUID(), name: "InsuranceClaimStateChanged", occurredAt: at, tenantId: orgId, idempotencyKey: `InsuranceClaimStateChanged:${stage}:${"claimId" in r ? r.claimId : r.preauthId}:${r.status}:${r.history.length}`,
      payload: insuranceCore.claimStateChangedData(stage, r) }, { aggregates: { ...VERTICAL_AGGREGATES, InsuranceClaimStateChanged: ["InsuranceClaim", "claimId"] }, contract: contractPort, routed: verticalRoutedWhen(await flagOn(c, orgId, FLAG_VERTICAL_EVENTS)), strict: process.env.KX_CONTRACT_STRICT === "1", conflictTarget: "idempotency_key" });
  const gate = (c: Tx, orgId: string) => requireFeature(c, orgId, FLAG);

  async function upsertPayer(p: Principal, i: { payerRef?: unknown; name?: unknown; mode?: unknown; currency?: unknown; plans?: unknown; active?: unknown }) {
    requirePermission(p, "radiology.admin");
    const payer = { orgRef: p.orgId, payerRef: String(i.payerRef ?? ""), name: String(i.name ?? ""), mode: i.mode as insuranceCore.PayerMode, currency: String(i.currency ?? ""), plans: (i.plans ?? []) as insuranceCore.Plan[], active: i.active !== false };
    if (!/^[a-z0-9_-]{2,60}$/.test(payer.payerRef) || !payer.name.trim()) throw new DomainError("INVALID_INPUT", "payerRef and name are required");
    tryE(() => new insuranceCore.PayerRegistry().addPayer(payer));
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      await c.query("insert into insurance_payers(org_id,payer_ref,name,mode,currency,plans,active) values($1,$2,$3,$4,$5,$6,$7) on conflict (org_id,payer_ref) do update set name=excluded.name, mode=excluded.mode, currency=excluded.currency, plans=excluded.plans, active=excluded.active",
        [p.orgId, payer.payerRef, payer.name.trim(), payer.mode, payer.currency, JSON.stringify(payer.plans), payer.active]);
      await audit(c, p.orgId, p.userId, "PAYER_SAVED", "payer", payer.payerRef, { mode: payer.mode });
      return { payerRef: payer.payerRef, mode: payer.mode };
    });
  }
  async function setPriceList(p: Principal, payerRef: string, i: { planRef?: unknown; currency?: unknown; entries?: unknown }) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const reg = await registry(c, p.orgId);
      const list = { orgRef: p.orgId, payerRef, ...(typeof i.planRef === "string" && i.planRef ? { planRef: i.planRef } : {}), currency: String(i.currency ?? ""), entries: (i.entries ?? []) as insuranceCore.PriceEntry[] };
      tryE(() => reg.setPriceList(list));
      await c.query("insert into insurance_price_lists(org_id,payer_ref,plan_ref,currency,entries) values($1,$2,$3,$4,$5) on conflict (org_id,payer_ref,plan_ref) do update set currency=excluded.currency, entries=excluded.entries",
        [p.orgId, payerRef, list.planRef ?? "", list.currency, JSON.stringify(list.entries)]);
      await audit(c, p.orgId, p.userId, "PRICE_LIST_SAVED", "payer", payerRef, { planRef: list.planRef ?? null, entries: list.entries.length });
      return { payerRef, planRef: list.planRef ?? null, entries: list.entries.length };
    });
  }
  async function listPayers(p: Principal) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => ({ payers: (await c.query("select payer_ref, name, mode, currency, plans, active from insurance_payers where org_id=$1 order by name", [p.orgId])).rows }));
  }
  /** Contracted price and the split between payer and patient for one service on a date. */
  async function insuranceQuote(p: Principal, q: { payerRef: string; planRef?: string; serviceId: string; on?: string }) {
    requirePermission(p, "radiology.register");
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId); const reg = await registry(c, p.orgId); const on = (q.on ?? d.now()).slice(0, 10);
      const price = reg.contractedPrice({ orgRef: p.orgId, payerRef: q.payerRef, ...(q.planRef ? { planRef: q.planRef } : {}), serviceRef: q.serviceId, on });
      if (!price) throw new DomainError("NO_CONTRACTED_PRICE", "this payer has no contracted price for the service on that date (never assumed zero)");
      const plan = q.planRef ? reg.plan(p.orgId, q.payerRef, q.planRef) : undefined;
      const share = insuranceCore.splitShare({ amountMinor: price.priceMinor, coverageBps: plan?.coverageBps ?? 0, ...(plan?.copayMinor !== undefined ? { copayMinor: plan.copayMinor } : {}), excluded: !!plan?.excludedServices?.includes(q.serviceId) });
      return { ...price, ...share, preauthRequired: !!plan?.preauthRequired?.includes(q.serviceId) };
    });
  }
  async function checkEligibility(p: Principal, i: { patientKey?: unknown; payerRef?: unknown; planRef?: unknown; memberRef?: unknown; serviceIds?: unknown; manual?: unknown; validUntil?: unknown }) {
    requirePermission(p, "radiology.register"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      if (typeof i.patientKey !== "string" || !(await c.query("select 1 from patients where patient_key=$1", [i.patientKey])).rowCount) throw new DomainError("NOT_FOUND", "patient");
      const reg = await registry(c, p.orgId); const payer = reg.payer(p.orgId, String(i.payerRef)); if (!payer) throw new DomainError("NOT_FOUND", "payer");
      const plan = typeof i.planRef === "string" ? reg.plan(p.orgId, payer.payerRef, i.planRef) : undefined;
      const rec = tryE(() => insuranceCore.recordEligibility({ checkId: `elg_${randomUUID().slice(0, 12)}`, product: "RADIOLOGY", orgRef: p.orgId, patientRef: i.patientKey as string,
        payer: { payerRef: payer.payerRef, mode: payer.mode, ...(plan ? { planRef: plan.planRef } : {}), ...(typeof i.memberRef === "string" ? { memberRef: i.memberRef } : {}) }, ...(Array.isArray(i.serviceIds) ? { serviceRefs: i.serviceIds as string[] } : {}),
        currency: payer.currency, ...(typeof i.validUntil === "string" ? { validUntil: i.validUntil } : {}), checkedAt: now, ...(i.manual ? { manual: i.manual as never } : {}), ...(plan ? { plan } : {}) }));
      await c.query("insert into insurance_eligibility(org_id,id,patient_key,data,checked_at) values($1,$2,$3,$4,$5)", [p.orgId, rec.checkId, rec.patientRef, JSON.stringify(rec), now]);
      await audit(c, p.orgId, p.userId, "ELIGIBILITY_RECORDED", "eligibility", rec.checkId, { status: rec.status, mode: payer.mode });
      return rec;
    });
  }
  async function createPreauth(p: Principal, i: { patientKey?: unknown; payerRef?: unknown; planRef?: unknown; memberRef?: unknown; items?: unknown }) {
    requirePermission(p, "radiology.register"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const reg = await registry(c, p.orgId); const payer = reg.payer(p.orgId, String(i.payerRef)); if (!payer) throw new DomainError("NOT_FOUND", "payer");
      const pa = tryE(() => insuranceCore.newPreauth({ preauthId: `pa_${randomUUID().slice(0, 12)}`, product: "RADIOLOGY", orgRef: p.orgId, patientRef: String(i.patientKey), currency: payer.currency, updatedAt: now,
        payer: { payerRef: payer.payerRef, mode: payer.mode, ...(typeof i.planRef === "string" ? { planRef: i.planRef } : {}), ...(typeof i.memberRef === "string" ? { memberRef: i.memberRef } : {}) }, items: (i.items ?? []) as insuranceCore.InsuranceItem[] }));
      await c.query("insert into insurance_preauths(org_id,id,patient_key,status,data,updated_at) values($1,$2,$3,$4,$5,$6)", [p.orgId, pa.preauthId, pa.patientRef, pa.status, JSON.stringify(pa), now]);
      await emitClaim(c, p.orgId, "PREAUTHORISATION", pa, now);
      return pa;
    });
  }
  async function movePreauthorisation(p: Principal, id: string, i: { to?: unknown; payerReference?: unknown; approvedMinor?: unknown; sessionsApproved?: unknown; validUntil?: unknown }) {
    requirePermission(p, "radiology.register"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const row = (await c.query("select data from insurance_preauths where org_id=$1 and id=$2 for update", [p.orgId, id])).rows[0]; if (!row) throw new DomainError("NOT_FOUND", "pre-authorisation");
      const pa = tryE(() => insuranceCore.movePreauth(row.data as Preauth, i.to as insuranceCore.PreauthStatus, now, { byRef: p.userId, ...(typeof i.payerReference === "string" ? { payerReference: i.payerReference } : {}),
        ...(Array.isArray(i.approvedMinor) ? { approvedMinor: i.approvedMinor as number[] } : {}), ...(typeof i.sessionsApproved === "number" ? { sessionsApproved: i.sessionsApproved } : {}), ...(typeof i.validUntil === "string" ? { validUntil: i.validUntil } : {}) }));
      await c.query("update insurance_preauths set status=$3, data=$4, updated_at=$5 where org_id=$1 and id=$2", [p.orgId, id, pa.status, JSON.stringify(pa), now]);
      await emitClaim(c, p.orgId, "PREAUTHORISATION", pa, now);
      return pa;
    });
  }
  /** A draft claim (idempotent on the key); the advisory check lists missing pre-authorisation, exclusions, prices above contract, unusable eligibility. */
  async function createClaim(p: Principal, i: { patientKey?: unknown; payerRef?: unknown; planRef?: unknown; memberRef?: unknown; items?: unknown; preauthId?: unknown; invoiceRef?: unknown; idempotencyKey?: unknown; serviceDate?: unknown }) {
    requirePermission(p, "radiology.register"); const now = d.now();
    if (typeof i.idempotencyKey !== "string" || i.idempotencyKey.length < 8) throw new DomainError("INVALID_INPUT", "idempotencyKey (8 characters or more) is required");
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const prior = (await c.query("select data from insurance_claims where org_id=$1 and idempotency_key=$2", [p.orgId, i.idempotencyKey])).rows[0]; if (prior) return { claim: prior.data as Claim, replayed: true };
      const reg = await registry(c, p.orgId); const payer = reg.payer(p.orgId, String(i.payerRef)); if (!payer) throw new DomainError("NOT_FOUND", "payer");
      const claim = tryE(() => new insuranceCore.ClaimBook().create({ claimId: `clm_${randomUUID().slice(0, 12)}`, idempotencyKey: i.idempotencyKey as string, product: "RADIOLOGY", orgRef: p.orgId, patientRef: String(i.patientKey),
        payer: { payerRef: payer.payerRef, mode: payer.mode, ...(typeof i.planRef === "string" ? { planRef: i.planRef } : {}), ...(typeof i.memberRef === "string" ? { memberRef: i.memberRef } : {}) },
        ...(typeof i.preauthId === "string" ? { preauthId: i.preauthId } : {}), ...(typeof i.invoiceRef === "string" ? { invoiceRef: i.invoiceRef } : {}), items: (i.items ?? []) as insuranceCore.InsuranceItem[], currency: payer.currency, updatedAt: now }));
      const pa = claim.preauthId ? (await c.query("select data from insurance_preauths where org_id=$1 and id=$2", [p.orgId, claim.preauthId])).rows[0]?.data as Preauth | undefined : undefined;
      const el = (await c.query("select data from insurance_eligibility where org_id=$1 and patient_key=$2 order by checked_at desc limit 1", [p.orgId, claim.patientRef])).rows[0]?.data as insuranceCore.EligibilityRecord | undefined;
      const check = insuranceCore.checkClaim(claim, { registry: reg, serviceDate: typeof i.serviceDate === "string" ? i.serviceDate : now.slice(0, 10), ...(pa ? { preauth: pa } : {}), ...(el ? { eligibility: el } : {}) });
      await c.query("insert into insurance_claims(org_id,id,idempotency_key,patient_key,status,data,updated_at) values($1,$2,$3,$4,$5,$6,$7)", [p.orgId, claim.claimId, i.idempotencyKey, claim.patientRef, claim.status, JSON.stringify(claim), now]);
      await emitClaim(c, p.orgId, "CLAIM", claim, now);
      return { claim, check };
    });
  }
  /** submit (once), review, decision per item (MANUAL entry; MOCK: the engine's deterministic payer), remittance, cancel. */
  async function claimAction(p: Principal, id: string, action: string, i: { approvedMinor?: unknown; rejectionCode?: unknown; paidMinor?: unknown; remittanceRef?: unknown; items?: unknown; idempotencyKey?: unknown } = {}) {
    requirePermission(p, "radiology.register"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const row = (await c.query("select data from insurance_claims where org_id=$1 and id=$2 for update", [p.orgId, id])).rows[0]; if (!row) throw new DomainError("NOT_FOUND", "claim");
      const cur = row.data as Claim; const b = bookWith(cur);
      let next: Claim; let fresh: Claim | undefined;
      if (action === "submit") next = tryE(() => b.submit(p.orgId, id, now, p.userId));
      else if (action === "review") next = tryE(() => b.inReview(p.orgId, id, now));
      else if (action === "cancel") next = tryE(() => b.cancel(p.orgId, id, now, p.userId));
      else if (action === "adjudicate") {
        const dec = cur.payer.mode === "MOCK" && i.approvedMinor === undefined ? insuranceCore.mockAdjudication(cur) : { approvedMinor: i.approvedMinor as number[], ...(typeof i.rejectionCode === "string" ? { rejectionCode: i.rejectionCode } : {}) };
        next = tryE(() => b.adjudicate(p.orgId, id, { ...dec, at: now, byRef: p.userId }));
      } else if (action === "remit") next = tryE(() => b.remit(p.orgId, id, { paidMinor: Number(i.paidMinor), remittanceRef: String(i.remittanceRef ?? ""), at: now, byRef: p.userId }));
      else if (action === "resubmit") {
        if (typeof i.idempotencyKey !== "string" || i.idempotencyKey.length < 8) throw new DomainError("INVALID_INPUT", "idempotencyKey is required");
        fresh = tryE(() => b.resubmit(p.orgId, id, { claimId: `clm_${randomUUID().slice(0, 12)}`, idempotencyKey: i.idempotencyKey as string, items: (i.items ?? cur.items) as insuranceCore.InsuranceItem[], updatedAt: now }));
        next = b.get(p.orgId, id)!;
      } else throw new DomainError("INVALID_INPUT", "unknown claim action");
      if (next !== cur) { await c.query("update insurance_claims set status=$3, data=$4, updated_at=$5 where org_id=$1 and id=$2", [p.orgId, id, next.status, JSON.stringify(next), now]); await emitClaim(c, p.orgId, "CLAIM", next, now); }
      if (fresh) { await c.query("insert into insurance_claims(org_id,id,idempotency_key,patient_key,status,data,updated_at) values($1,$2,$3,$4,$5,$6,$7) on conflict (org_id,idempotency_key) do nothing", [p.orgId, fresh.claimId, i.idempotencyKey, fresh.patientRef, fresh.status, JSON.stringify(fresh), now]); await emitClaim(c, p.orgId, "CLAIM", fresh, now); }
      await audit(c, p.orgId, p.userId, `CLAIM_${action.toUpperCase()}`, "claim", id, { status: next.status });
      return fresh ? { claim: next, resubmitted: fresh } : { claim: next };
    });
  }
  async function listClaims(p: Principal, q: { status?: string } = {}) {
    requirePermission(p, "radiology.finance.view");
    return db.tenant(p.orgId, async (c) => {
      const claims = (await c.query("select data from insurance_claims where org_id=$1 and ($2::text is null or status=$2) order by updated_at desc limit 500", [p.orgId, q.status ?? null])).rows.map((r) => r.data as Claim);
      const currency = claims[0]?.currency ?? "EGP";
      return { claims, denials: insuranceCore.denialSummary(claims.filter((x) => x.currency === currency), currency) };
    });
  }
  /** What the claims desk has to act on, oldest first. */
  async function insuranceQueues(p: Principal) {
    requirePermission(p, "radiology.finance.view");
    return db.tenant(p.orgId, async (c) => {
      // ponytail: newest 2000 of each; page when an organisation outgrows it
      const claims = (await c.query("select data, updated_at from insurance_claims where org_id=$1 order by updated_at desc limit 2000", [p.orgId])).rows;
      const preauths = (await c.query("select data from insurance_preauths where org_id=$1 limit 2000", [p.orgId])).rows.map((r) => r.data as Preauth);
      return workQueues(claims.map((r) => { const x = r.data as Claim; return { claimId: x.claimId, payerRef: x.payer.payerRef, currency: x.currency, status: x.status, totalMinor: x.totalMinor, approvedMinor: x.approvedMinor, paidMinor: x.paidMinor, since: [...x.history].reverse().find((h) => h.status === x.status)?.at ?? new Date(r.updated_at).toISOString() }; }),
        preauths.map((x) => ({ id: x.preauthId, payerRef: x.payer.payerRef, status: x.status, since: x.history[0]?.at ?? d.now() })), d.now().slice(0, 10),
        (await c.query("select claim_id, filed_at from claim_appeals where org_id=$1 and outcome is null", [p.orgId])).rows.flatMap((a) => { const x = claims.map((r) => r.data as Claim).find((k) => k.claimId === a.claim_id); return x ? [{ id: x.claimId, payerRef: x.payer.payerRef, status: x.status, since: new Date(a.filed_at as string).toISOString() }] : []; }));
    });
  }

  async function claimAppeals(p: Principal, claimId: string) {
    requirePermission(p, "radiology.finance.view");
    return db.tenant(p.orgId, async (c) => ({ items: (await c.query("select id, reason, filed_at, outcome, outcome_note, decided_at from claim_appeals where org_id=$1 and claim_id=$2 order by filed_at desc", [p.orgId, claimId])).rows }));
  }
  // records that the payer's answer is disputed; no amount changes: what the payer then decides is recorded on the claim as usual
  async function fileAppeal(p: Principal, claimId: string, i: { reason?: unknown }) {
    requirePermission(p, "radiology.register");
    const reason = typeof i.reason === "string" ? i.reason.trim() : "";
    if (reason.length < 5 || reason.length > 500) throw new DomainError("INVALID_INPUT", "reason is required");
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const row = (await c.query("select data from insurance_claims where org_id=$1 and id=$2 for update", [p.orgId, claimId])).rows[0]; if (!row) throw new DomainError("NOT_FOUND", "claim");
      if (!APPEALABLE.includes((row.data as Claim).status)) throw new DomainError("INVALID_TRANSITION", "only a rejected or partly approved claim can be appealed");
      if ((await c.query("select 1 from claim_appeals where org_id=$1 and claim_id=$2 and outcome is null", [p.orgId, claimId])).rows.length) throw new DomainError("INVALID_TRANSITION", "an appeal for this claim is already open");
      const id = `apl_${randomUUID().slice(0, 12)}`;
      await c.query("insert into claim_appeals(org_id,id,claim_id,reason,filed_by) values($1,$2,$3,$4,$5)", [p.orgId, id, claimId, reason, p.userId]);
      await audit(c, p.orgId, p.userId, "CLAIM_APPEAL_FILED", "claim", claimId, { appealId: id });
      return { id };
    });
  }
  async function decideAppeal(p: Principal, id: string, i: { outcome?: unknown; note?: unknown }) {
    requirePermission(p, "radiology.register");
    if (!["UPHELD", "OVERTURNED", "WITHDRAWN"].includes(i.outcome as string)) throw new DomainError("INVALID_INPUT", "outcome is UPHELD, OVERTURNED or WITHDRAWN");
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const row = (await c.query("update claim_appeals set outcome=$3, outcome_note=$4, decided_by=$5, decided_at=now() where org_id=$1 and id=$2 and outcome is null returning claim_id", [p.orgId, id, i.outcome, typeof i.note === "string" ? i.note.slice(0, 500) : null, p.userId])).rows[0];
      if (!row) throw new DomainError("INVALID_TRANSITION", "this appeal is not open");
      await audit(c, p.orgId, p.userId, "CLAIM_APPEAL_DECIDED", "claim", row.claim_id as string, { appealId: id, outcome: i.outcome as string });
      return { id, outcome: i.outcome };
    });
  }
  return { claimAppeals, fileAppeal, decideAppeal, insuranceQueues, upsertPayer, setPriceList, listPayers, insuranceQuote, checkEligibility, createPreauth, movePreauthorisation, createClaim, claimAction, listClaims };
}
