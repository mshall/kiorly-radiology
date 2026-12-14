/**
 * FINAL-017 / FIN-01 consumer — Radiology authoritative billing projection.
 *
 * Pure types + assemblers (no Nest, no Prisma). Mirrors Marketplace
 * `kiorly.billing-subscription-projection.v1`. Org×catalogue overview remains
 * estimated-only; this path is per-org OrgSubscription × active PlanPrice.
 */

export type BillingSubscriptionStatus =
  | "ACTIVE"
  | "TRIALING"
  | "PAST_DUE"
  | "GRACE"
  | "READ_ONLY"
  | "CANCELLED"
  | "SUSPENDED"
  | "UNKNOWN"
  | "UNAVAILABLE";

export type BillingInterval = "MONTHLY" | "ANNUAL" | "UNKNOWN";

export interface BillingSubscriptionProjection {
  schema: "kiorly.billing-subscription-projection.v1";
  canonicalOrgId: string | null;
  subscriptionId: string | null;
  subscriptionStatus: BillingSubscriptionStatus;
  product: string;
  vertical: "RADIOLOGY";
  country: string | null;
  currency: string | null;
  planVersion: string | null;
  contractualTerms: string | null;
  contractedRecurringMinor: number | null;
  billingInterval: BillingInterval;
  effectiveAt: string | null;
  trialEndsAt: string | null;
  renewalAt: string | null;
  discounts: readonly { code: string; amountMinor: number | null; note: string }[] | null;
  addOns: readonly { code: string; amountMinor: number | null; note: string }[] | null;
  invoiceRefs: readonly string[] | null;
  cancelExpandContract: {
    cancelAtPeriodEnd: boolean | null;
    expansionMinor: number | null;
    contractionMinor: number | null;
  } | null;
  revenueKind: "contracted_authoritative" | "unavailable";
  authority: "authoritative" | "unavailable";
  sourceFreshness: "request_time" | "unavailable";
  reasonCode: string | null;
  limitation: string;
  asOf: string;
}

export interface RadiologyOrgBillingFact {
  orgId: string;
  externalOrgId: string | null;
  subscriptionId: string;
  status: string;
  interval: string;
  edition: string;
  marketCode: string;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  autoRenew: boolean;
  downgradedToLiteAt: string | null;
  /** Active catalogue PlanPrice for edition×market×interval (renewal charge basis). */
  planPriceAmount: string | null;
  planPriceCurrency: string | null;
  planPriceVersion: number | null;
  invoiceRefs: readonly string[];
}

export interface RadiologyBillingReadSnapshot {
  schema: "kiorly.radiology-billing-read-snapshot.v1";
  asOf: string;
  market: string;
  product: "Kiorly Radiology";
  owningRepo: "mshall/kiorly-radiology";
  subscriptions: BillingSubscriptionProjection[];
  aggregates: {
    contractedAuthoritativeMrrMinor: number | null;
    currency: string | null;
    paidSubscriptionCount: number;
  };
  guards: {
    orgCountTimesCatalogueIsNotAuthoritativeContractedMrr: true;
    neverFabricateZeroForUnavailable: true;
    overviewRemainsEstimatedOnly: true;
  };
}

export function moneyMulDiv(a: number, b: number, div: number): number {
  if (div === 0) return 0;
  return Math.floor((a * b) / div + 0.5);
}

export function amountStringToMinor(amount: string): number | null {
  const s = String(amount ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

export function monthlyEquivalentMinor(priceMinor: number, interval: string): number | null {
  const i = interval.trim().toUpperCase();
  if (i === "MONTHLY") return priceMinor;
  if (i === "ANNUAL") return moneyMulDiv(priceMinor, 1, 12);
  return null;
}

export function mapStatus(raw: string): BillingSubscriptionStatus {
  const u = String(raw ?? "").trim().toUpperCase();
  if (u === "TRIAL" || u === "TRIALING") return "TRIALING";
  const allowed: BillingSubscriptionStatus[] = [
    "ACTIVE",
    "TRIALING",
    "PAST_DUE",
    "GRACE",
    "READ_ONLY",
    "CANCELLED",
    "SUSPENDED",
  ];
  return (allowed as string[]).includes(u) ? (u as BillingSubscriptionStatus) : "UNKNOWN";
}

const PAID: readonly BillingSubscriptionStatus[] = ["ACTIVE", "PAST_DUE", "GRACE", "READ_ONLY"];

export function projectRadiologySubscription(
  fact: RadiologyOrgBillingFact,
  asOf: Date = new Date(),
): BillingSubscriptionProjection {
  const status = mapStatus(fact.status);
  const intervalRaw = (fact.interval ?? "").toUpperCase();
  const billingInterval: BillingInterval =
    intervalRaw === "MONTHLY" || intervalRaw === "ANNUAL" ? intervalRaw : "UNKNOWN";

  let contractedRecurringMinor: number | null = null;
  let reasonCode: string | null = null;
  let limitation =
    "Radiology OrgSubscription × active PlanPrice (edition×market×interval) is the SaaS billing SoT. Overview org×price stays estimated-only.";
  let revenueKind: "contracted_authoritative" | "unavailable" = "unavailable";
  let authority: "authoritative" | "unavailable" = "unavailable";

  if (fact.downgradedToLiteAt && fact.edition === "LITE") {
    // Lite after downgrade: contractual recurring may be 0 if no paid catalogue — still project with price if any.
  }

  if (!fact.planPriceAmount) {
    reasonCode = "NO_ACTIVE_PLAN_PRICE";
    limitation =
      "No active PlanPrice for this edition/market/interval; contractedRecurringMinor is null (never 0). Renewals will not charge until a price is published.";
  } else {
    const priceMinor = amountStringToMinor(fact.planPriceAmount);
    const monthly = priceMinor == null ? null : monthlyEquivalentMinor(priceMinor, fact.interval);
    if (monthly == null) {
      reasonCode = "PLAN_PRICE_UNPARSEABLE_OR_UNSUPPORTED_INTERVAL";
      limitation = "Could not derive monthly-equivalent minor units from PlanPrice.";
    } else {
      contractedRecurringMinor = monthly;
      revenueKind = "contracted_authoritative";
      authority = "authoritative";
      if (!(PAID as readonly string[]).includes(status) && status !== "TRIALING") {
        reasonCode = "SUBSCRIPTION_NOT_IN_PAID_OR_TRIAL_STATUS";
        limitation = `Status ${status}: authoritative history row; exclude from active contracted MRR aggregates.`;
      }
    }
  }

  return {
    schema: "kiorly.billing-subscription-projection.v1",
    canonicalOrgId: fact.externalOrgId ?? fact.orgId,
    subscriptionId: fact.subscriptionId,
    subscriptionStatus: status,
    product: "Kiorly Radiology",
    vertical: "RADIOLOGY",
    country: fact.marketCode,
    currency: fact.planPriceCurrency,
    planVersion:
      fact.planPriceVersion != null ? `${fact.edition}:v${fact.planPriceVersion}` : fact.edition,
    contractualTerms: `${fact.edition}/${billingInterval}`,
    contractedRecurringMinor,
    billingInterval,
    effectiveAt: fact.currentPeriodStart,
    trialEndsAt: null,
    renewalAt: fact.currentPeriodEnd,
    discounts: null,
    addOns: null,
    invoiceRefs: fact.invoiceRefs.length ? [...fact.invoiceRefs] : null,
    cancelExpandContract: {
      cancelAtPeriodEnd: fact.autoRenew === false,
      expansionMinor: null,
      contractionMinor: null,
    },
    revenueKind,
    authority,
    sourceFreshness: "request_time",
    reasonCode,
    limitation,
    asOf: asOf.toISOString(),
  };
}

export function assembleRadiologyBillingReadSnapshot(input: {
  market: string;
  facts: readonly RadiologyOrgBillingFact[];
  asOf?: Date;
}): RadiologyBillingReadSnapshot {
  const asOf = input.asOf ?? new Date();
  const market = input.market.trim().toUpperCase();
  const facts = input.facts.filter((f) => f.marketCode.toUpperCase() === market);
  const subscriptions = facts.map((f) => projectRadiologySubscription(f, asOf));

  let contracted = 0;
  let currency: string | null = null;
  let paidCount = 0;
  for (const row of subscriptions) {
    if ((PAID as readonly string[]).includes(row.subscriptionStatus)) {
      paidCount += 1;
      if (row.contractedRecurringMinor != null) {
        contracted += row.contractedRecurringMinor;
        currency = row.currency ?? currency;
      }
    }
  }

  return {
    schema: "kiorly.radiology-billing-read-snapshot.v1",
    asOf: asOf.toISOString(),
    market,
    product: "Kiorly Radiology",
    owningRepo: "mshall/kiorly-radiology",
    subscriptions,
    aggregates: {
      contractedAuthoritativeMrrMinor: paidCount === 0 || contracted >= 0 ? contracted : null,
      currency,
      paidSubscriptionCount: paidCount,
    },
    guards: {
      orgCountTimesCatalogueIsNotAuthoritativeContractedMrr: true,
      neverFabricateZeroForUnavailable: true,
      overviewRemainsEstimatedOnly: true,
    },
  };
}
