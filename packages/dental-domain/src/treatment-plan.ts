import { DomainError, applyEvent, newTracked, validatePlanItems, blockingDependencies, recordSession, planProgress, canonicalJson } from "@kiorly/vertical-framework";
import type { MachineDef, Tracked, PlanItemCore, PlanProgress, ApplyOptions } from "@kiorly/vertical-framework";
import { createHash } from "node:crypto";
import { procedure } from "./procedures.ts";
import { isToothAbsent } from "./odontogram.ts";
import type { DentalExam } from "./odontogram.ts";
import { toothInfo, validSurfaces } from "./numbering.ts";
import type { Surface } from "./numbering.ts";

/**
 * Treatment planning (ADR-072 pattern): CLINICAL status, PAYMENT status and INSURANCE status are three independent machines.
 * Payment and insurance never gate clinical work; clinical rules (acceptance, consent, dependencies, tooth state, imaging) do.
 */
export type PlanState = "DRAFT" | "PRESENTED" | "ACCEPTED" | "IN_PROGRESS" | "COMPLETED" | "DECLINED" | "SUPERSEDED" | "CANCELLED";
export type PlanEvent = "present" | "accept" | "decline" | "start" | "complete" | "supersede" | "cancel";
export const PLAN_STATES: readonly PlanState[] = ["DRAFT", "PRESENTED", "ACCEPTED", "IN_PROGRESS", "COMPLETED", "DECLINED", "SUPERSEDED", "CANCELLED"];
export const planMachine: MachineDef<PlanState, PlanEvent> = {
  name: "dental-treatment-plan", initial: "DRAFT", terminal: ["COMPLETED", "DECLINED", "SUPERSEDED", "CANCELLED"],
  transitions: {
    DRAFT: { present: "PRESENTED", supersede: "SUPERSEDED", cancel: "CANCELLED" },
    PRESENTED: { accept: "ACCEPTED", decline: "DECLINED", supersede: "SUPERSEDED", cancel: "CANCELLED" },
    ACCEPTED: { start: "IN_PROGRESS", supersede: "SUPERSEDED", cancel: "CANCELLED" },
    IN_PROGRESS: { complete: "COMPLETED", supersede: "SUPERSEDED", cancel: "CANCELLED" },
  },
};

export type PaymentState = "UNBILLED" | "ESTIMATED" | "INVOICED" | "PARTIALLY_PAID" | "PAID" | "REFUNDED" | "WRITTEN_OFF";
export type PaymentEvent = "estimate" | "invoice" | "pay_part" | "pay_full" | "refund" | "write_off";
export const PAYMENT_STATES: readonly PaymentState[] = ["UNBILLED", "ESTIMATED", "INVOICED", "PARTIALLY_PAID", "PAID", "REFUNDED", "WRITTEN_OFF"];
export const paymentMachine: MachineDef<PaymentState, PaymentEvent> = {
  name: "dental-item-payment", initial: "UNBILLED", terminal: ["REFUNDED", "WRITTEN_OFF"],
  transitions: {
    UNBILLED: { estimate: "ESTIMATED", invoice: "INVOICED" },
    ESTIMATED: { invoice: "INVOICED", estimate: "ESTIMATED" },
    INVOICED: { pay_part: "PARTIALLY_PAID", pay_full: "PAID", write_off: "WRITTEN_OFF" },
    PARTIALLY_PAID: { pay_part: "PARTIALLY_PAID", pay_full: "PAID", write_off: "WRITTEN_OFF", refund: "REFUNDED" },
    PAID: { refund: "REFUNDED" },
  },
};

export type InsuranceState = "NOT_APPLICABLE" | "PREAUTH_REQUIRED" | "PREAUTH_SUBMITTED" | "APPROVED" | "PARTIALLY_APPROVED" | "DENIED" | "CLAIMED" | "SETTLED";
export type InsuranceEvent = "require_preauth" | "submit" | "approve" | "approve_part" | "deny" | "claim" | "settle" | "resubmit";
export const INSURANCE_STATES: readonly InsuranceState[] = ["NOT_APPLICABLE", "PREAUTH_REQUIRED", "PREAUTH_SUBMITTED", "APPROVED", "PARTIALLY_APPROVED", "DENIED", "CLAIMED", "SETTLED"];
export const insuranceMachine: MachineDef<InsuranceState, InsuranceEvent> = {
  name: "dental-item-insurance", initial: "NOT_APPLICABLE", terminal: ["SETTLED"],
  transitions: {
    NOT_APPLICABLE: { require_preauth: "PREAUTH_REQUIRED", claim: "CLAIMED" },
    PREAUTH_REQUIRED: { submit: "PREAUTH_SUBMITTED" },
    PREAUTH_SUBMITTED: { approve: "APPROVED", approve_part: "PARTIALLY_APPROVED", deny: "DENIED" },
    DENIED: { resubmit: "PREAUTH_SUBMITTED" },
    APPROVED: { claim: "CLAIMED" },
    PARTIALLY_APPROVED: { claim: "CLAIMED" },
    CLAIMED: { settle: "SETTLED", deny: "DENIED" },
  },
};

export interface TreatmentItem extends PlanItemCore {
  procedureCode: string;
  tooth?: number;
  surfaces?: Surface[];
  quadrant?: 1 | 2 | 3 | 4;
  arch?: "UPPER" | "LOWER";
  note?: string;
  /** Per-item consent for irreversible or surgical procedures (separate from plan acceptance). */
  consentRef?: string;
  payment: Tracked<PaymentState>;
  insurance: Tracked<InsuranceState>;
}
export interface TreatmentPlan {
  id: string; patientRef: string; version: number; supersedesPlanId: string | null;
  clinical: Tracked<PlanState>;
  items: TreatmentItem[];
  /** Hash of the item list the patient accepted; a changed plan needs a new acceptance (revise = new version). */
  acceptedDigest: string | null;
  acceptance: { by: "PATIENT" | "GUARDIAN"; guardianRef?: string; consentRef: string; at: string } | null;
}

export interface NewItem { id: string; procedureCode: string; phase: number; tooth?: number; surfaces?: Surface[]; quadrant?: 1 | 2 | 3 | 4; arch?: "UPPER" | "LOWER"; sessionsPlanned?: number; dependsOn?: string[]; note?: string }

export function validateItem(i: NewItem): string[] {
  const p = procedure(i.procedureCode); const out: string[] = [];
  if (!p) return [`${i.id}: unknown procedure ${i.procedureCode}`];
  if ((p.scope === "TOOTH" || p.scope === "SURFACES") && i.tooth === undefined) out.push(`${i.id}: ${p.code} needs a tooth`);
  if (i.tooth !== undefined) { try { toothInfo(i.tooth); } catch { out.push(`${i.id}: invalid tooth ${i.tooth}`); } }
  if (p.scope === "SURFACES") {
    if (!i.surfaces?.length) out.push(`${i.id}: ${p.code} needs surfaces`);
    else if (i.tooth !== undefined && out.length === 0) { const v = new Set(validSurfaces(i.tooth)); for (const s of i.surfaces) if (!v.has(s)) out.push(`${i.id}: surface ${s} not on tooth ${i.tooth}`); }
  }
  if (p.scope === "QUADRANT" && !i.quadrant) out.push(`${i.id}: ${p.code} needs a quadrant`);
  if (p.scope === "ARCH" && !i.arch) out.push(`${i.id}: ${p.code} needs an arch`);
  if (p.code === "KD-PULPOTOMY" && i.tooth !== undefined && out.length === 0 && !toothInfo(i.tooth).primary) out.push(`${i.id}: pulpotomy item is for primary teeth`);
  return out;
}

export function draftPlan(i: { id: string; patientRef: string; items: NewItem[]; supersedes?: TreatmentPlan }): TreatmentPlan {
  const issues = i.items.flatMap(validateItem);
  const items: TreatmentItem[] = i.items.map((n) => ({
    id: n.id, procedureCode: n.procedureCode, phase: n.phase, sessionsPlanned: n.sessionsPlanned ?? procedure(n.procedureCode)?.defaultSessions ?? 1, sessionsDone: 0,
    dependsOn: n.dependsOn ?? [], status: "PLANNED",
    ...(n.tooth !== undefined ? { tooth: n.tooth } : {}), ...(n.surfaces ? { surfaces: n.surfaces } : {}), ...(n.quadrant ? { quadrant: n.quadrant } : {}), ...(n.arch ? { arch: n.arch } : {}), ...(n.note ? { note: n.note } : {}),
    payment: newTracked(paymentMachine, `${i.id}:${n.id}:pay`), insurance: newTracked(insuranceMachine, `${i.id}:${n.id}:ins`),
  }));
  issues.push(...validatePlanItems(items));
  if (issues.length) throw new DomainError("PLAN_INVALID", issues.join("; "));
  return { id: i.id, patientRef: i.patientRef, version: i.supersedes ? i.supersedes.version + 1 : 1, supersedesPlanId: i.supersedes?.id ?? null, clinical: newTracked(planMachine, i.id), items, acceptedDigest: null, acceptance: null };
}

/** Digest of the clinical content of a plan (procedures, teeth, surfaces, sessions, order), excluding money and insurance. */
export function planDigest(p: TreatmentPlan): string {
  const body = p.items.map((i) => ({ id: i.id, c: i.procedureCode, t: i.tooth ?? null, s: i.surfaces ?? [], q: i.quadrant ?? null, a: i.arch ?? null, n: i.sessionsPlanned, d: i.dependsOn, ph: i.phase }));
  return createHash("sha256").update(canonicalJson({ plan: p.id, v: p.version, body })).digest("hex");
}

export function planEvent(p: TreatmentPlan, e: PlanEvent, o: ApplyOptions): TreatmentPlan {
  if (e === "accept") throw new DomainError("USE_ACCEPT", "use acceptPlan (consent is required)");
  return { ...p, clinical: applyEvent(planMachine, p.clinical, e, o).entity };
}

/** Patient (or guardian for a minor) accepts the presented plan; the consent reference is mandatory and the content is pinned. */
export function acceptPlan(p: TreatmentPlan, a: { by: "PATIENT" | "GUARDIAN"; guardianRef?: string; consentRef: string; patientIsMinor: boolean }, o: ApplyOptions): TreatmentPlan {
  if (!a.consentRef) throw new DomainError("CONSENT_REQUIRED", "plan acceptance needs a consent record");
  if (a.patientIsMinor && a.by !== "GUARDIAN") throw new DomainError("GUARDIAN_REQUIRED", "a minor's plan is accepted by a guardian");
  if (a.by === "GUARDIAN" && !a.guardianRef) throw new DomainError("GUARDIAN_REQUIRED", "guardian reference missing");
  const r = applyEvent(planMachine, p.clinical, "accept", o);
  if (r.replayed) return p;
  return { ...p, clinical: r.entity, acceptedDigest: planDigest(p), acceptance: { by: a.by, ...(a.guardianRef ? { guardianRef: a.guardianRef } : {}), consentRef: a.consentRef, at: o.at } };
}

export interface StartContext {
  latestExam?: DentalExam;
  /** Modalities of imaging studies linked to the patient and recent enough per configuration. */
  availableImaging: string[];
  /** Accepted and IGNORED: payment and insurance never gate clinical work (asserted by tests). */
  paymentState?: PaymentState;
  insuranceState?: InsuranceState;
}
export interface StartDecision { allowed: boolean; reasons: string[] }

export function canStartItem(p: TreatmentPlan, itemId: string, ctx: StartContext): StartDecision {
  const reasons: string[] = []; const it = p.items.find((i) => i.id === itemId);
  if (!it) return { allowed: false, reasons: ["ITEM_NOT_FOUND"] };
  const def = procedure(it.procedureCode);
  if (p.clinical.state !== "ACCEPTED" && p.clinical.state !== "IN_PROGRESS") reasons.push("PLAN_NOT_ACCEPTED");
  if (p.acceptedDigest && p.acceptedDigest !== planDigest(p)) reasons.push("PLAN_CHANGED_SINCE_ACCEPTANCE");
  if (it.status !== "PLANNED" && it.status !== "IN_PROGRESS") reasons.push(`ITEM_${it.status}`);
  if (blockingDependencies(p.items, itemId).length) reasons.push("DEPENDENCY_NOT_DONE");
  if (def?.requiresConsent && !it.consentRef) reasons.push("ITEM_CONSENT_REQUIRED");
  if (it.tooth !== undefined && isToothAbsent(ctx.latestExam, it.tooth) && !def?.replacesMissingTooth) reasons.push("TOOTH_ABSENT");
  if (def?.requiresImaging?.length && !def.requiresImaging.some((m) => ctx.availableImaging.includes(m))) reasons.push("IMAGING_REQUIRED");
  return { allowed: reasons.length === 0, reasons };
}

export function recordItemConsent(p: TreatmentPlan, itemId: string, consentRef: string): TreatmentPlan {
  if (!consentRef) throw new DomainError("CONSENT_REQUIRED", "consent reference missing");
  return { ...p, items: p.items.map((i) => (i.id === itemId ? { ...i, consentRef } : i)) };
}

/** Completes one session of an item (clinical only). Starts the plan on its first session and completes it on the last. */
export function completeSession(p: TreatmentPlan, itemId: string, ctx: StartContext, o: ApplyOptions): TreatmentPlan {
  const d = canStartItem(p, itemId, ctx);
  if (!d.allowed) throw new DomainError("CANNOT_START", d.reasons.join(","));
  let next: TreatmentPlan = { ...p, items: recordSession(p.items, itemId) };
  if (next.clinical.state === "ACCEPTED") next = { ...next, clinical: applyEvent(planMachine, next.clinical, "start", { ...o, key: `${o.key}:start` }).entity };
  const active = next.items.filter((i) => i.status !== "CANCELLED" && i.status !== "DEFERRED");
  if (active.length && active.every((i) => i.status === "DONE")) next = { ...next, clinical: applyEvent(planMachine, next.clinical, "complete", { ...o, key: `${o.key}:complete` }).entity };
  return next;
}

export function setItemStatus(p: TreatmentPlan, itemId: string, status: "DEFERRED" | "CANCELLED" | "PLANNED", reason: string): TreatmentPlan {
  if (!reason?.trim()) throw new DomainError("REASON_REQUIRED", "a reason is required");
  return { ...p, items: p.items.map((i) => { if (i.id !== itemId) return i; if (i.status === "DONE") throw new DomainError("ITEM_DONE", "a completed item cannot change"); return { ...i, status, note: reason.trim() }; }) };
}

export function itemPaymentEvent(p: TreatmentPlan, itemId: string, e: PaymentEvent, o: ApplyOptions): TreatmentPlan {
  return { ...p, items: p.items.map((i) => (i.id === itemId ? { ...i, payment: applyEvent(paymentMachine, i.payment, e, o).entity } : i)) };
}
export function itemInsuranceEvent(p: TreatmentPlan, itemId: string, e: InsuranceEvent, o: ApplyOptions): TreatmentPlan {
  return { ...p, items: p.items.map((i) => (i.id === itemId ? { ...i, insurance: applyEvent(insuranceMachine, i.insurance, e, o).entity } : i)) };
}

export interface PriceList { currency: string; pricesMinor: Record<string, number> }
export interface Estimate { currency: string; lines: { itemId: string; code: string; priceMinor: number | null }[]; totalMinor: number; complete: boolean; missingPrices: string[] }
/** Estimate from the organisation's own price list. A missing price is reported, never assumed to be zero or filled in. */
export function estimatePlan(p: TreatmentPlan, prices: PriceList): Estimate {
  const lines = p.items.filter((i) => i.status !== "CANCELLED").map((i) => ({ itemId: i.id, code: i.procedureCode, priceMinor: Number.isInteger(prices.pricesMinor[i.procedureCode]) && (prices.pricesMinor[i.procedureCode] as number) >= 0 ? (prices.pricesMinor[i.procedureCode] as number) : null }));
  const missing = [...new Set(lines.filter((l) => l.priceMinor === null).map((l) => l.code))];
  return { currency: prices.currency, lines, totalMinor: lines.reduce((a, l) => a + (l.priceMinor ?? 0), 0), complete: missing.length === 0, missingPrices: missing };
}

export function planStatus(p: TreatmentPlan): { clinical: PlanState; progress: PlanProgress; payment: Record<PaymentState, number>; insurance: Record<InsuranceState, number> } {
  const count = <S extends string>(states: readonly S[], pick: (i: TreatmentItem) => S) => Object.fromEntries(states.map((s) => [s, p.items.filter((i) => pick(i) === s).length])) as Record<S, number>;
  return { clinical: p.clinical.state, progress: planProgress(p.items), payment: count(PAYMENT_STATES, (i) => i.payment.state), insurance: count(INSURANCE_STATES, (i) => i.insurance.state) };
}
