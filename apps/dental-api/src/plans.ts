import { consentSupports, acceptPlan, completeSession, draftPlan, estimatePlan, imagingAvailableFor, itemInsuranceEvent, itemPaymentEvent, planEvent, planStatus, recordItemConsent, setItemStatus } from "@kiorly/dental-domain";
import type { ConsentRecord, DentalExam, InsuranceEvent, LinkedStudy, PaymentEvent, PriceList, TreatmentPlan } from "@kiorly/dental-domain";
import { DomainError } from "@kiorly/vertical-framework";
import type { ApplyOptions } from "@kiorly/vertical-framework";
import { emit } from "./outbox.ts";
import { arr, bad, checkRev, ident, notFound, obj, oneOf, patientDob, row, str } from "./core.ts";
import type { Ctx, Op, Rec } from "./core.ts";

const view = (r: Rec) => ({ id: r.id, rev: r.rv, plan: r.plan as TreatmentPlan });
const opts = (x: Ctx, suffix = ""): ApplyOptions => ({ key: `${x.key}${suffix}`, actor: x.p.userId, at: x.now });
const ageYears = (dob: string, now: string) => { const d = new Date(dob), n = new Date(now); let a = n.getUTCFullYear() - d.getUTCFullYear(); if (n.getUTCMonth() < d.getUTCMonth() || (n.getUTCMonth() === d.getUTCMonth() && n.getUTCDate() < d.getUTCDate())) a--; return a; };

export async function studiesFor(x: Ctx, patientRef: string): Promise<LinkedStudy[]> {
  return (await x.c.query("select study_uid, modality, taken_at, teeth, accession from imaging_studies where org_id=$1 and patient_ref=$2", [x.orgId, patientRef])).rows
    .map((r) => ({ studyInstanceUid: r.study_uid, modality: r.modality, takenAt: (r.taken_at as Date).toISOString(), teeth: r.teeth, ...(r.accession ? { accession: r.accession } : {}) }));
}

/** The consent must exist, belong to the patient, not be withdrawn, and (when it names a plan or item) be for this one. */
async function requireConsent(x: Ctx, ref: string, patientRef: string, scope: { planId?: string; itemId?: string }) {
  const r = await x.c.query("select consent from consents where org_id=$1 and id=$2", [x.orgId, ref]);
  const v = consentSupports(r.rowCount ? (r.rows[0].consent as ConsentRecord) : undefined, patientRef, scope);
  if (!v.ok) throw new DomainError("CONSENT_REQUIRED", v.reason ?? "consent");
}

export function plansApi(op: Op) {
  /** Locks the plan, applies a domain function, saves with a bumped revision. The revision check is the optimistic concurrency control. */
  async function mutate(x: Ctx, i: Rec, f: (p: TreatmentPlan, r: Rec) => Promise<TreatmentPlan> | TreatmentPlan) {
    const id = ident(i.planId, "planId"); const r = await row(x.c, "plans", x.orgId, id, true); checkRev(r, i.expectedRev);
    const next = await f(r.plan as TreatmentPlan, r);
    await x.c.query("update plans set plan=$3, clinical_state=$4, rv=rv+1, applied_keys=applied_keys || $5::jsonb where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(next), next.clinical.state, JSON.stringify([x.key])]);
    return { before: r.plan as TreatmentPlan, after: next, out: view(await row(x.c, "plans", x.orgId, id)) };
  }
  const item = (p: TreatmentPlan, id: string) => { const it = p.items.find((n) => n.id === id); if (!it) throw notFound(`plan item ${id}`); return it; };

  const draft = op({ name: "draft-plan", perm: ["dental.plan"], write: true, entity: "plan" }, async (x, i: Rec) => {
    const id = ident(i.planId, "planId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    let supersedes: TreatmentPlan | undefined;
    if (i.supersedesPlanId) {
      const prev = await row(x.c, "plans", x.orgId, ident(i.supersedesPlanId, "supersedesPlanId"), true);
      supersedes = prev.plan as TreatmentPlan;
      if (supersedes.patientRef !== patientRef) throw bad("the superseded plan belongs to another patient");
      const old = planEvent(supersedes, "supersede", opts(x, ":supersede"));
      await x.c.query("update plans set plan=$3, clinical_state=$4, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, prev.id, JSON.stringify(old), old.clinical.state]);
    }
    const plan = draftPlan({ id, patientRef, items: arr(i.items, "items") as never, ...(supersedes ? { supersedes } : {}) });
    await x.c.query("insert into plans(org_id,id,patient_ref,clinical_state,plan,applied_keys) values($1,$2,$3,$4,$5,$6)", [x.orgId, id, patientRef, plan.clinical.state, JSON.stringify(plan), JSON.stringify([x.key])]);
    return view(await row(x.c, "plans", x.orgId, id));
  });
  const event = (name: string, e: "present" | "decline" | "cancel") => op({ name, perm: ["dental.plan"], write: true, entity: "plan" }, async (x, i: Rec) => (await mutate(x, i, (p) => planEvent(p, e, opts(x)))).out);
  const accept = op({ name: "accept-plan", perm: ["dental.plan"], write: true, entity: "plan" }, async (x, i: Rec) => {
    const r = await mutate(x, i, async (p) => {
      // Minor status is derived from the registered date of birth and the configured age, never taken from the request.
      await requireConsent(x, ident(i.consentRef ?? "", "consentRef"), p.patientRef, { planId: p.id });
      const minor = ageYears(await patientDob(x.c, x.orgId, p.patientRef), x.now) < (await x.cfg()).minorAgeYears;
      return acceptPlan(p, { by: oneOf(i.by, "by", ["PATIENT", "GUARDIAN"]), ...(i.guardianRef ? { guardianRef: ident(i.guardianRef, "guardianRef") } : {}), consentRef: ident(i.consentRef ?? "", "consentRef"), patientIsMinor: minor }, opts(x));
    });
    const a = r.after;
    if (a.acceptedDigest && a.acceptance) await emit(x.c, x.orgId, "DentalTreatmentPlanAccepted", { planId: a.id, patientRef: a.patientRef, version: a.version, acceptedDigest: a.acceptedDigest, acceptedAt: a.acceptance.at }, `DentalTreatmentPlanAccepted:${a.id}:${a.version}`, x.now);
    return r.out;
  });
  const itemConsent = op({ name: "record-item-consent", perm: ["dental.plan", "dental.treat"], write: true, entity: "plan" }, async (x, i: Rec) =>
    (await mutate(x, i, async (p) => { const it = item(p, ident(i.itemId, "itemId")); await requireConsent(x, ident(i.consentRef ?? "", "consentRef"), p.patientRef, { planId: p.id, itemId: it.id }); return recordItemConsent(p, it.id, ident(i.consentRef ?? "", "consentRef")); })).out);
  const session = op({ name: "complete-session", perm: ["dental.treat"], write: true, entity: "plan" }, async (x, i: Rec) => {
    const r = await mutate(x, i, async (p) => {
      const ex = (await x.c.query("select * from exams where org_id=$1 and patient_ref=$2 and status='SIGNED' order by version desc limit 1", [x.orgId, p.patientRef])).rows[0] as Rec | undefined;
      const latestExam: DentalExam | undefined = ex ? { dentition: ex.dentition, snapshot: { chartId: ex.chart_id, kind: ex.meta.kind, subjectRef: ex.patient_ref, version: ex.version, supersedesVersion: ex.meta.supersedesVersion, amendReason: ex.meta.amendReason, status: ex.status, recordedBy: ex.meta.recordedBy, takenAt: ex.meta.takenAt, findings: ex.findings, signedBy: ex.meta.signedBy, signedAt: ex.meta.signedAt, sealSha256: ex.seal } } : undefined;
      const available = imagingAvailableFor(await studiesFor(x, p.patientRef), (await x.cfg()).imagingMaxAgeDays, x.now);
      // Payment and insurance state are deliberately NOT passed: they never gate clinical work.
      return completeSession(p, ident(i.itemId, "itemId"), { ...(latestExam ? { latestExam } : {}), availableImaging: available }, opts(x));
    });
    const id = ident(i.itemId, "itemId"); const was = item(r.before, id), now = item(r.after, id);
    if (was.status !== "DONE" && now.status === "DONE") await emit(x.c, x.orgId, "DentalTreatmentItemCompleted", { planId: r.after.id, itemId: id, procedureCode: now.procedureCode, completedAt: x.now }, `DentalTreatmentItemCompleted:${r.after.id}:${id}`, x.now);
    return r.out;
  });
  const itemState = op({ name: "set-item-status", perm: ["dental.plan"], write: true, entity: "plan" }, async (x, i: Rec) =>
    (await mutate(x, i, (p) => setItemStatus(p, item(p, ident(i.itemId, "itemId")).id, oneOf(i.status, "status", ["DEFERRED", "CANCELLED", "PLANNED"]), str(i.reason, "reason", 300)))).out);
  const payment = op({ name: "item-payment-event", perm: ["dental.plan", "dental.admin"], write: true, entity: "plan" }, async (x, i: Rec) =>
    (await mutate(x, i, (p) => itemPaymentEvent(p, item(p, ident(i.itemId, "itemId")).id, str(i.event, "event", 30) as PaymentEvent, opts(x)))).out);
  const insurance = op({ name: "item-insurance-event", perm: ["dental.plan", "dental.admin"], write: true, entity: "plan" }, async (x, i: Rec) =>
    (await mutate(x, i, (p) => itemInsuranceEvent(p, item(p, ident(i.itemId, "itemId")).id, str(i.event, "event", 30) as InsuranceEvent, opts(x)))).out);

  const get = op({ name: "get-plan", perm: ["dental.view"] }, async (x, i: { planId: string }) => view(await row(x.c, "plans", x.orgId, i.planId)));
  const list = op({ name: "list-plans", perm: ["dental.view"] }, async (x, i: { patientRef: string }) => ({ plans: (await x.c.query("select * from plans where org_id=$1 and patient_ref=$2 order by created_at", [x.orgId, i.patientRef])).rows.map((r) => view(r as Rec)) }));
  const status = op({ name: "plan-status", perm: ["dental.view"] }, async (x, i: { planId: string }) => planStatus((await row(x.c, "plans", x.orgId, i.planId)).plan as TreatmentPlan));
  /** Estimate from the organisation's own price list (request body or stored configuration). A missing price is reported, never assumed. */
  const estimate = op({ name: "estimate-plan", perm: ["dental.view", "dental.billing.view"] }, async (x, i: Rec) => {
    const p = (await row(x.c, "plans", x.orgId, ident(i.planId, "planId"))).plan as TreatmentPlan;
    let prices: PriceList;
    if (i.prices) { const o = obj(i.prices, "prices"); prices = { currency: str(o.currency, "currency", 3), pricesMinor: obj(o.pricesMinor, "pricesMinor") as Record<string, number> }; }
    else { const r = await x.c.query("select value from config where org_id=$1 and key='price_list' order by version desc limit 1", [x.orgId]); prices = r.rowCount ? r.rows[0].value : { currency: (await x.cfg()).currency, pricesMinor: {} }; }
    return estimatePlan(p, prices);
  });
  void DomainError;
  return { draft, present: event("present-plan", "present"), accept, decline: event("decline-plan", "decline"), cancel: event("cancel-plan", "cancel"), itemConsent, session, itemState, payment, insurance, get, list, status, estimate };
}
