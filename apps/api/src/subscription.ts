import { randomUUID } from "node:crypto";
import { KernelError, KiorlyPayBillingCharge, ModeSelectedBillingCharge, PlanCatalog, SubscriptionEngine, policyFromJson } from "@kiorly/commerce-kernel";
import type { BillingChargePort, BillingInterval, EventRow, InvoiceRow, InvoiceWhere, KiorlyPayChargeSavedMethod, LifecycleHooks, NoticeRow, OrgRow, PlanPrice, StoreTx, SubscriptionRow, SubscriptionStore, SubscriptionWhere } from "@kiorly/commerce-kernel";
import { DomainError, radiologyManifest } from "@kiorly/radiology-domain";
import { requirePermission, requireRole } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Db, Tx } from "./db.ts";
import { KIORLY_PAY_FLAG, PRODUCT_CODE } from "./online-payments.ts";
import { flagOn } from "./pacs-integration.ts";

/**
 * E33 SaaS subscription on the shared @kiorly/commerce-kernel (0.1.0): plan activation, renewal, dunning and the downgrade to Lite with a read-only grace
 * window are the kernel's SubscriptionEngine. Radiology keeps only:
 *  - the plan catalogue (editions over the manifest's capabilities, LITE at rank 0);
 *  - the SubscriptionStore adapter over its SUB-01 tables (migration 039);
 *  - authorisation (a centre administrator changes its own plan; a Kiorly administrator sets plan prices and forces auto-renew);
 *  - the billing wiring: the kernel's mock unless RM_BILLING_MODE=real, and then Kiorly Pay only while radiology.kiorly_pay is on for that centre (live
 *    payments stay OFF); a real charge is only ever pending until the signed PaymentIntentStatusChanged arrives (applyRenewalOutcome).
 * No price row = nothing activated and nothing charged (NO_ACTIVE_PRICE, NEEDS_HUMAN). No subscription logic lives here.
 */
export const SUBJECT_SAAS_INVOICE = "radiology_subscription_invoice";
/** Kiorly Pay renewals are not configured here (no saved-method client or no Kiorly SaaS merchant): nothing was sent. */
export class RenewalsNotConfigured extends Error { readonly code = "PAY_NOT_CONFIGURED"; constructor() { super("Kiorly Pay renewals are not configured"); this.name = "RenewalsNotConfigured"; } }

type Capability = (typeof radiologyManifest.capabilities)[number];
const CORE: readonly Capability[] = ["patient-management", "staff-management", "organization-management", "branch-management", "department-management", "appointment-scheduling", "resource-scheduling", "service-catalog", "digital-orders", "digital-referrals", "clinical-documentation", "billing", "payments", "notifications", "secure-documents", "audit-logging", "consent", "patient-results-access", "subscription-management"] as Capability[];
/**
 * Radiology editions. The capability split and the limits are a product draft (limits null = nothing enforced or promised); prices are not decided here
 * (plan_prices, set by a Kiorly administrator). Clinical safety controls are never plan-gated.
 * Egypt pilot targets (publish via setPlanPrice — not public self-serve): Standalone ≈ RADIOLOGY_PRO MONTHLY 1499 EGP;
 * Internal department add-on ≈ 799 EGP still needs a dedicated edition/add-on SKU (gap).
 */
export const radiologyCatalog = new PlanCatalog<Capability>([
  { edition: "LITE", rank: 0, maxUsers: null, maxBranches: null, capabilities: CORE, addOns: [] },
  { edition: "RADIOLOGY_PRO", rank: 1, maxUsers: null, maxBranches: null, capabilities: [...radiologyManifest.capabilities] as Capability[], addOns: [] },
]);

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const d = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string));
const subOf = (r: Record<string, unknown>): SubscriptionRow => ({
  orgId: r.org_id as string, status: r.status as SubscriptionRow["status"], interval: r.billing_interval as BillingInterval, autoRenew: !!r.auto_renew,
  autoRenewForced: (r.auto_renew_forced as "ON" | "OFF" | null) ?? null, autoRenewChangedAt: d(r.auto_renew_changed_at), autoRenewChangedBy: (r.auto_renew_changed_by as string) ?? null,
  currentPeriodStart: new Date(r.current_period_start as string), currentPeriodEnd: new Date(r.current_period_end as string),
  paymentTokenRef: (r.payment_token_ref as string) ?? null, paymentBrand: (r.payment_brand as string) ?? null, paymentLast4: (r.payment_last4 as string) ?? null,
  paymentExpMonth: n(r.payment_exp_month), paymentExpYear: n(r.payment_exp_year), failedAttempts: Number(r.failed_attempts), firstFailedAt: d(r.first_failed_at),
  nextRetryAt: d(r.next_retry_at), previousEdition: (r.previous_edition as string) ?? null, downgradedToLiteAt: d(r.downgraded_to_lite_at), downgradeReason: (r.downgrade_reason as string) ?? null,
  liteReadOnlyGraceUntil: d(r.lite_read_only_grace_until),
});
const invOf = (r: Record<string, unknown>): InvoiceRow => ({
  id: r.id as string, orgId: r.org_id as string, number: r.number as string, periodKey: r.period_key as string, periodStart: new Date(r.period_start as string), periodEnd: new Date(r.period_end as string),
  edition: r.edition as string, currency: r.currency as string, subtotalMinor: Number(r.subtotal_minor), taxMinor: Number(r.tax_minor), totalMinor: Number(r.total_minor),
  status: r.status as InvoiceRow["status"], attempts: Number(r.attempts), providerRef: (r.provider_ref as string) ?? null, issuedAt: new Date(r.issued_at as string), paidAt: d(r.paid_at),
});
const SUB_COL: Record<keyof SubscriptionRow, string> = {
  orgId: "org_id", status: "status", interval: "billing_interval", autoRenew: "auto_renew", autoRenewForced: "auto_renew_forced", autoRenewChangedAt: "auto_renew_changed_at",
  autoRenewChangedBy: "auto_renew_changed_by", currentPeriodStart: "current_period_start", currentPeriodEnd: "current_period_end", paymentTokenRef: "payment_token_ref",
  paymentBrand: "payment_brand", paymentLast4: "payment_last4", paymentExpMonth: "payment_exp_month", paymentExpYear: "payment_exp_year", failedAttempts: "failed_attempts",
  firstFailedAt: "first_failed_at", nextRetryAt: "next_retry_at", previousEdition: "previous_edition", downgradedToLiteAt: "downgraded_to_lite_at", downgradeReason: "downgrade_reason",
  liteReadOnlyGraceUntil: "lite_read_only_grace_until",
};
const INV_COL: Record<keyof InvoiceRow, string> = {
  id: "id", orgId: "org_id", number: "number", periodKey: "period_key", periodStart: "period_start", periodEnd: "period_end", edition: "edition", currency: "currency",
  subtotalMinor: "subtotal_minor", taxMinor: "tax_minor", totalMinor: "total_minor", status: "status", attempts: "attempts", providerRef: "provider_ref", issuedAt: "issued_at", paidAt: "paid_at",
};
/** "set a=$k, ..." from a patch; parameters appended to `args`. */
function setClause<T extends object>(patch: Partial<T>, cols: Record<keyof T, string>, args: unknown[]): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(patch)) { const col = cols[k as keyof T]; if (!col || v === undefined) continue; args.push(v); parts.push(`${col}=$${args.length}`); }
  return parts.join(", ");
}

/** The kernel's SubscriptionStore over migration 039. One database transaction per `transaction(fn)`; rows read inside it are locked (FOR UPDATE). */
export class SqlSubscriptionStore implements SubscriptionStore {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }
  private one<T>(fn: (tx: StoreTx) => Promise<T>) { return this.db.system((c) => fn(txOver(c, false))); }
  transaction<T>(fn: (tx: StoreTx) => Promise<T>): Promise<T> { return this.db.system((c) => fn(txOver(c, true))); }
  async subscriptions(scope?: { orgIds?: readonly string[]; limit?: number }): Promise<SubscriptionRow[]> {
    return this.db.system(async (c) => (await c.query(`select * from org_subscriptions where ($1::text[] is null or org_id = any($1)) order by org_id limit $2`, [scope?.orgIds ? [...scope.orgIds] : null, scope?.limit ?? 10_000])).rows.map(subOf));
  }
  org(orgId: string) { return this.one((t) => t.org(orgId)); }
  subscription(orgId: string) { return this.one((t) => t.subscription(orgId)); }
  createSubscription(row: SubscriptionRow) { return this.one((t) => t.createSubscription(row)); }
  updateSubscription(orgId: string, patch: Partial<SubscriptionRow>, where?: SubscriptionWhere) { return this.one((t) => t.updateSubscription(orgId, patch, where)); }
  setEditionIf(orgId: string, expected: string, next: string) { return this.one((t) => t.setEditionIf(orgId, expected, next)); }
  createInvoice(row: InvoiceRow) { return this.one((t) => t.createInvoice(row)); }
  invoice(id: string) { return this.one((t) => t.invoice(id)); }
  latestIssuedInvoice(orgId: string) { return this.one((t) => t.latestIssuedInvoice(orgId)); }
  updateInvoice(id: string, patch: Partial<InvoiceRow>, where?: InvoiceWhere) { return this.one((t) => t.updateInvoice(id, patch, where)); }
  deleteInvoice(id: string, where: InvoiceWhere) { return this.one((t) => t.deleteInvoice(id, where)); }
  addEvent(e: EventRow) { return this.one((t) => t.addEvent(e)); }
  addNotice(x: NoticeRow) { return this.one((t) => t.addNotice(x)); }
  noticeKeys(orgId: string, prefix: string) { return this.one((t) => t.noticeKeys(orgId, prefix)); }
  planPrice(edition: string, marketCode: string, interval: BillingInterval, at: Date) { return this.one((t) => t.planPrice(edition, marketCode, interval, at)); }
}

function txOver(c: Tx, lock: boolean): StoreTx {
  const forUpdate = lock ? " for update" : "";
  return {
    async org(orgId): Promise<OrgRow | null> { const r = (await c.query(`select id, edition, market_code from organizations where id=$1${forUpdate}`, [orgId])).rows[0]; return r ? { orgId: r.id, edition: r.edition, marketCode: r.market_code } : null; },
    async subscription(orgId) { const r = (await c.query(`select * from org_subscriptions where org_id=$1${forUpdate}`, [orgId])).rows[0]; return r ? subOf(r) : null; },
    async createSubscription(row) {
      const args: unknown[] = []; const cols = Object.keys(row).map((k) => SUB_COL[k as keyof SubscriptionRow]);
      const vals = Object.values(row).map((v) => { args.push(v); return `$${args.length}`; });
      await c.query(`insert into org_subscriptions(${cols.join(",")}) values(${vals.join(",")}) on conflict (org_id) do nothing`, args);
      return subOf((await c.query("select * from org_subscriptions where org_id=$1", [row.orgId])).rows[0]);
    },
    async updateSubscription(orgId, patch, where) {
      const args: unknown[] = [orgId]; const set = setClause(patch, SUB_COL, args); if (!set) return 0;
      const conds = ["org_id=$1"];
      if (where?.currentPeriodEnd) { args.push(where.currentPeriodEnd); conds.push(`current_period_end=$${args.length}`); }
      if (where?.currentPeriodEndLte) { args.push(where.currentPeriodEndLte); conds.push(`current_period_end<=$${args.length}`); }
      if (where?.status) { args.push(where.status); conds.push(`status=$${args.length}`); }
      return (await c.query(`update org_subscriptions set ${set} where ${conds.join(" and ")}`, args)).rowCount ?? 0;
    },
    async setEditionIf(orgId, expected, next) { return (await c.query("update organizations set edition=$3 where id=$1 and edition=$2", [orgId, expected, next])).rowCount ?? 0; },
    async createInvoice(row) {
      const args: unknown[] = []; const cols = Object.keys(row).map((k) => INV_COL[k as keyof InvoiceRow]);
      const vals = Object.values(row).map((v) => { args.push(v); return `$${args.length}`; });
      return (await c.query(`insert into subscription_invoices(${cols.join(",")}) values(${vals.join(",")}) on conflict (org_id, period_key) do nothing`, args)).rowCount ? "CREATED" : "DUPLICATE";
    },
    async invoice(id) { const r = (await c.query(`select * from subscription_invoices where id=$1${forUpdate}`, [id])).rows[0]; return r ? invOf(r) : null; },
    async latestIssuedInvoice(orgId) { const r = (await c.query(`select * from subscription_invoices where org_id=$1 and status='ISSUED' order by issued_at desc, id desc limit 1${forUpdate}`, [orgId])).rows[0]; return r ? invOf(r) : null; },
    async updateInvoice(id, patch, where) {
      const args: unknown[] = [id]; const set = setClause(patch, INV_COL, args); if (!set) return 0;
      const conds = ["id=$1"];
      if (where?.status) { args.push(where.status); conds.push(`status=$${args.length}`); }
      if (where?.attempts !== undefined) { args.push(where.attempts); conds.push(`attempts=$${args.length}`); }
      return (await c.query(`update subscription_invoices set ${set} where ${conds.join(" and ")}`, args)).rowCount ?? 0;
    },
    async deleteInvoice(id, where) {
      const args: unknown[] = [id]; const conds = ["id=$1"];
      if (where.status) { args.push(where.status); conds.push(`status=$${args.length}`); }
      if (where.attempts !== undefined) { args.push(where.attempts); conds.push(`attempts=$${args.length}`); }
      return (await c.query(`delete from subscription_invoices where ${conds.join(" and ")}`, args)).rowCount ?? 0;
    },
    async addEvent(e) { await c.query("insert into subscription_events(org_id, type, from_state, to_state, actor_id, at) values($1,$2,$3,$4,$5,$6)", [e.orgId, e.type, e.from === null ? null : JSON.stringify(e.from), JSON.stringify(e.to), e.actorId, e.at]); },
    async addNotice(x) { return (await c.query("insert into subscription_notices(org_id, dedupe_key, kind, payload, not_before, created_at) values($1,$2,$3,$4,$5,$6) on conflict do nothing", [x.orgId, x.dedupeKey, x.kind, JSON.stringify(x.payload), x.notBefore, x.createdAt])).rowCount ? "CREATED" : "DUPLICATE"; },
    async noticeKeys(orgId, prefix) { return (await c.query("select dedupe_key from subscription_notices where org_id=$1 and starts_with(dedupe_key, $2)", [orgId, prefix])).rows.map((r) => r.dedupe_key as string); },
    async planPrice(edition, marketCode, interval, at): Promise<PlanPrice | null> {
      const r = (await c.query("select * from plan_prices where edition=$1 and market_code=$2 and billing_interval=$3 and valid_from <= $4 and (valid_to is null or valid_to > $4) order by valid_from desc limit 1", [edition, marketCode, interval, at])).rows[0];
      return r ? { edition: r.edition, marketCode: r.market_code, interval: r.billing_interval, amountMinor: Number(r.amount_minor), currency: r.currency, validFrom: new Date(r.valid_from), validTo: d(r.valid_to) } : null;
    },
  };
}

export interface SubscriptionDeps {
  db: Db; now: () => string;
  /** RM_BILLING_MODE: anything other than "real" is the kernel's mock (live payments OFF). */
  billingMode?: () => string | undefined;
  /** The Kiorly Pay saved-method charge (pay-contract chargeSavedMethod toward the Kiorly SaaS merchant); absent = a real-mode renewal is refused (nothing charged). */
  chargeSavedMethod?: KiorlyPayChargeSavedMethod | null;
  /** KIORLY_PAY_SAAS_ORG_ID: the Kiorly SaaS merchant renewals are paid to (the callback's merchantRef must name it). */
  saasOrgId?: string;
  payCallbackSecrets?: string[]; payVerify?: import("@kiorly/vertical-framework").CallbackVerifier;
  subscriptionPolicyJson?: string;
  /** Tests: inject a billing port (the mock with its call log). */
  billing?: BillingChargePort;
}

export function subscriptionApi(dd: SubscriptionDeps) {
  const { db } = dd;
  const store = new SqlSubscriptionStore(db);
  const now = () => new Date(dd.now());
  // kernel 0.1.1: our own "not configured" error is named, so a renewal records renewal_charge_error and withdraws the invoice (an operator sees it) instead of reading as pending
  const real = () => new KiorlyPayBillingCharge(
    async (i) => { if (!dd.chargeSavedMethod) throw new RenewalsNotConfigured(); return dd.chargeSavedMethod(i); },
    (orgId) => db.tenant(orgId, (c) => flagOn(c, orgId, KIORLY_PAY_FLAG)), { isConfigError: (e) => e instanceof RenewalsNotConfigured });
  const billing = dd.billing ?? new ModeSelectedBillingCharge(() => dd.billingMode?.(), real);
  // dunning hooks run after commit: an audit row per lifecycle event and per notice (ids, editions, dates only). Delivery of notices through the MessagingHub
  // waits for a subscription template in the contracts catalogue; until then they stay in subscription_notices.
  const hooks: LifecycleHooks = {
    async onEvent(e) { await db.tenant(e.orgId, (c) => audit(c, e.orgId, e.actorId ?? "system:subscription", `SUBSCRIPTION_${e.type.toUpperCase()}`, "organization", e.orgId, { to: e.to })); },
    async onNotice(x) { await db.tenant(x.orgId, (c) => audit(c, x.orgId, "system:subscription", "SUBSCRIPTION_NOTICE", "organization", x.orgId, { kind: x.kind, dedupeKey: x.dedupeKey })); },
    onHookError(err, where) { console.error(JSON.stringify({ name: "subscription_hook_failed", where, error: (err as Error)?.message?.slice(0, 200) })); },
  };
  const engine = new SubscriptionEngine<Capability>({ store, billing, catalog: radiologyCatalog, policy: () => policyFromJson(dd.subscriptionPolicyJson), hooks, now, newId: () => randomUUID() });
  const conv = (e: unknown): never => { if (e instanceof KernelError) throw new DomainError(e.code as never, e.message); throw e; };
  const owner = (p: Principal) => requirePermission(p, "radiology.admin");
  const interval = (v: unknown): BillingInterval | undefined => v === undefined ? undefined : v === "MONTHLY" || v === "ANNUAL" ? v : (() => { throw new DomainError("INVALID_INPUT", "interval is MONTHLY or ANNUAL"); })();

  async function subscriptionView(p: Principal) {
    requirePermission(p, "radiology.view");
    const isOwner = p.permissions.includes("radiology.admin");
    await engine.ensure(p.orgId).catch(conv);
    const v = await engine.view(p.orgId, { isOwner }).catch(conv);
    const org = await store.org(p.orgId);
    const prices = await db.system(async (c) => (await c.query("select edition, billing_interval, amount_minor, currency from plan_prices where market_code=$1 and valid_from <= $2 and (valid_to is null or valid_to > $2) order by edition, billing_interval", [org?.marketCode ?? "EG", now()])).rows);
    return { ...v, plans: radiologyCatalog.plans.map((pl) => ({ edition: pl.edition, rank: pl.rank, relation: radiologyCatalog.relation(v.edition, pl.edition), prices: prices.filter((x) => x.edition === pl.edition).map((x) => ({ interval: x.billing_interval, amountMinor: Number(x.amount_minor), currency: x.currency })) })) };
  }
  async function subscriptionImpact(p: Principal, to?: string) {
    owner(p); if (to !== undefined && !radiologyCatalog.has(to)) throw new DomainError("INVALID_INPUT", "unknown edition"); await engine.ensure(p.orgId).catch(conv); return engine.impact(p.orgId, to).catch(conv); }
  async function subscriptionAutoRenew(p: Principal, b: { enabled?: unknown; confirmDowngrade?: unknown }) {
    owner(p); if (typeof b.enabled !== "boolean") throw new DomainError("INVALID_INPUT", "enabled is true or false");
    await engine.ensure(p.orgId).catch(conv); await engine.setAutoRenew(p.orgId, { enabled: b.enabled, confirmDowngrade: b.confirmDowngrade === true }, p.userId).catch(conv); return subscriptionView(p);
  }
  async function subscriptionPaymentMethod(p: Principal, b: { tokenRef?: unknown; brand?: unknown; last4?: unknown; expMonth?: unknown; expYear?: unknown }) {
    owner(p);
    if (typeof b.tokenRef !== "string" || typeof b.last4 !== "string") throw new DomainError("INVALID_INPUT", "tokenRef and last4 are required");
    await engine.ensure(p.orgId).catch(conv);
    await engine.setPaymentMethod(p.orgId, { tokenRef: b.tokenRef, last4: b.last4, ...(typeof b.brand === "string" ? { brand: b.brand } : {}), ...(typeof b.expMonth === "number" ? { expMonth: b.expMonth } : {}), ...(typeof b.expYear === "number" ? { expYear: b.expYear } : {}) }, p.userId).catch(conv);
    return subscriptionView(p);
  }
  async function subscriptionActivate(p: Principal, b: { edition?: unknown; interval?: unknown }) {
    owner(p);
    if (b.edition !== undefined && (typeof b.edition !== "string" || !radiologyCatalog.has(b.edition))) throw new DomainError("INVALID_INPUT", "unknown edition");
    await engine.ensure(p.orgId).catch(conv);
    const iv = interval(b.interval);
    return engine.activate(p.orgId, { ...(typeof b.edition === "string" ? { edition: b.edition } : {}), ...(iv ? { interval: iv } : {}) }, p.userId).catch(conv);
  }
  async function subscriptionForceAutoRenew(p: Principal, orgId: string, b: { force?: unknown; reason?: unknown }) {
    requireRole(p, "KIORLY_ADMIN");
    const force = b.force === "ON" || b.force === "OFF" ? b.force : b.force === null ? null : (() => { throw new DomainError("INVALID_INPUT", "force is ON, OFF or null"); })();
    if (typeof b.reason !== "string" || b.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a reason is required");
    await engine.ensure(orgId).catch(conv); await engine.forceAutoRenew(orgId, force, b.reason.trim(), p.userId).catch(conv); return { ok: true };
  }
  /** A Kiorly administrator sets a plan price: the open row is closed and the new one opened in one transaction (prices are never invented here). */
  async function setPlanPrice(p: Principal, b: { edition?: unknown; marketCode?: unknown; interval?: unknown; amountMinor?: unknown; currency?: unknown }) {
    requireRole(p, "KIORLY_ADMIN");
    if (typeof b.edition !== "string" || !radiologyCatalog.has(b.edition) || b.edition === "LITE") throw new DomainError("INVALID_INPUT", "a paid edition is required");
    const iv = interval(b.interval) ?? (() => { throw new DomainError("INVALID_INPUT", "interval is required"); })();
    const market = typeof b.marketCode === "string" && /^[A-Z]{2}$/.test(b.marketCode) ? b.marketCode : (() => { throw new DomainError("INVALID_INPUT", "marketCode is a two-letter country code"); })();
    const amount = Number(b.amountMinor); if (!Number.isSafeInteger(amount) || amount <= 0) throw new DomainError("INVALID_INPUT", "amountMinor must be a positive whole number of minor units");
    const currency = typeof b.currency === "string" && /^[A-Z]{3}$/.test(b.currency) ? b.currency : (() => { throw new DomainError("INVALID_INPUT", "currency is an ISO 4217 code"); })();
    const at = now();
    await db.system(async (c) => {
      await c.query("update plan_prices set valid_to=$4 where edition=$1 and market_code=$2 and billing_interval=$3 and valid_to is null", [b.edition, market, iv, at]);
      await c.query("insert into plan_prices(edition, market_code, billing_interval, amount_minor, currency, valid_from, created_by) values($1,$2,$3,$4,$5,$6,$7)", [b.edition, market, iv, amount, currency, at, p.userId]);
    });
    return { edition: b.edition, marketCode: market, interval: iv, amountMinor: amount, currency, validFrom: at.toISOString() };
  }
  /** Scheduler pass: renewals, dunning, downgrades and reminders for every centre with a subscription. */
  async function subscriptionTick(at?: Date, scope?: { orgIds?: readonly string[] }) { return engine.runDaily(at ?? now(), scope); }

  /**
   * The signed Kiorly Pay PaymentIntentStatusChanged for a renewal (subject radiology_subscription_invoice, merchantRef = the Kiorly SaaS merchant):
   * verified, applied once per event id (a failure lets Kiorly Pay retry), then the kernel's applyRenewalOutcome. Never touches the centre's ledger.
   */
  async function renewalCallback(raw: string, headers: Record<string, string | string[] | undefined>) {
    if (!dd.payVerify || !dd.payCallbackSecrets?.length) throw new DomainError("PAY_NOT_CONFIGURED", "payment callbacks are not configured");
    const h = (k: string) => { const v = headers[k]; return Array.isArray(v) ? v[0] ?? "" : v ?? ""; };
    const ts = h("x-kiorly-timestamp"), sig = h("x-kiorly-signature");
    if (!ts || !sig || !dd.payCallbackSecrets.some((secret) => dd.payVerify!({ secret, body: raw, timestamp: ts, signature: sig }).ok)) throw new DomainError("UNAUTHENTICATED", "the payment callback signature does not verify");
    const env = JSON.parse(raw) as { eventId?: unknown; type?: unknown; data?: { intentId?: unknown; status?: unknown; merchantRef?: { product?: unknown; orgId?: unknown }; subject?: { type?: unknown; id?: unknown } } };
    const dt = env.data ?? {};
    if (typeof env.eventId !== "string" || !env.eventId || typeof dt.intentId !== "string" || typeof dt.subject?.id !== "string") throw new DomainError("BAD_REQUEST", "not a Kiorly Pay renewal event");
    if (dt.merchantRef?.product !== PRODUCT_CODE) throw new DomainError("FORBIDDEN", "the event is for another product");
    if (!dd.saasOrgId || dt.merchantRef?.orgId !== dd.saasOrgId) throw new DomainError("FORBIDDEN", "a renewal must be paid to the Kiorly SaaS merchant");
    if (env.type !== "PaymentIntentStatusChanged") return { outcome: "IGNORED", eventId: env.eventId }; // SaaS refunds are Kiorly's, recorded on the platform
    const outcome = dt.status === "SUCCEEDED" ? "SUCCEEDED" : dt.status === "FAILED" || dt.status === "CANCELED" ? "FAILED" : null;
    if (!outcome) return { outcome: "IGNORED", eventId: env.eventId };
    const invoiceId = dt.subject.id; const eventId = env.eventId;
    const inv = await store.invoice(invoiceId); if (!inv) throw new DomainError("NOT_FOUND", "subscription invoice"); // refused, so Kiorly Pay retries once the invoice exists
    const fresh = (await db.system((c) => c.query("insert into subscription_pay_events(event_id, org_id, invoice_id, received_at) values($1,$2,$3,$4) on conflict do nothing", [eventId, inv.orgId, invoiceId, now()]))).rowCount;
    if (!fresh) return { outcome: "DUPLICATE", eventId };
    try {
      if (!(await engine.applyRenewalOutcome(invoiceId, dt.intentId, outcome, now()))) throw new DomainError("NOT_FOUND", "subscription invoice");
    } catch (e) { await db.system((c) => c.query("delete from subscription_pay_events where event_id=$1", [eventId])); throw conv(e); }
    return { outcome: "APPLIED", eventId };
  }
  /** True when a Kiorly Pay callback body is a renewal (routed here instead of the booking payments). */
  const isRenewalEvent = (raw: string) => { try { return (JSON.parse(raw) as { data?: { subject?: { type?: unknown } } }).data?.subject?.type === SUBJECT_SAAS_INVOICE; } catch { return false; } };

  return { subscriptionView, subscriptionImpact, subscriptionAutoRenew, subscriptionPaymentMethod, subscriptionActivate, subscriptionForceAutoRenew, setPlanPrice, subscriptionTick, subscriptionRenewalCallback: renewalCallback, isRenewalEvent, subscriptionEngine: engine };
}
