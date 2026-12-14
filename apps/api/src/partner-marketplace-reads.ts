/**
 * CLOSE-017 / CLOSE-020 — signed Marketplace partner reads for Radiology.
 */
import { verifyKiorlyRequest, KIORLY_HEADERS } from "@kiorly/contracts";
import { timingSafeEqual } from "node:crypto";
import type { Db } from "./db.ts";
import { assembleRadiologyBillingReadSnapshot, type RadiologyOrgBillingFact } from "./billing-projection.core.ts";

function plansAdminCred(env: NodeJS.ProcessEnv): { key: string; secret: string } | null {
  const key = (env.KIORLY_PLANS_ADMIN_CLIENT_KEY ?? env.RM_PLANS_ADMIN_CLIENT_KEY ?? "").trim();
  const secret = (env.KIORLY_PLANS_ADMIN_CLIENT_SECRET ?? env.RM_PLANS_ADMIN_CLIENT_SECRET ?? "").trim();
  if (!key || !secret || key.length < 8 || secret.length < 24) return null;
  return { key, secret };
}

const nonces = new Map<string, number>();

function verifyPlansAdmin(req: { headers: Record<string, string | string[] | undefined>; method: string; path: string }): boolean {
  const cred = plansAdminCred(process.env);
  if (!cred) return false;
  const h = (n: string) => { const v = req.headers[n.toLowerCase()]; return Array.isArray(v) ? v[0] ?? "" : v ?? ""; };
  const key = h(KIORLY_HEADERS.clientKey);
  if (!key || key.length !== cred.key.length || !timingSafeEqual(Buffer.from(key), Buffer.from(cred.key))) return false;
  const v = verifyKiorlyRequest({ headers: req.headers as Record<string, string>, method: req.method, path: req.path, body: "", secret: cred.secret });
  if (!v.ok) return false;
  const nonce = h(KIORLY_HEADERS.nonce);
  const now = Date.now();
  for (const [n, t] of nonces) if (now - t > 10 * 60_000) nonces.delete(n);
  if (nonces.has(nonce)) return false;
  nonces.set(nonce, now);
  return true;
}

function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export async function handlePartnerMarketplaceRead(
  db: Db,
  req: { method: string; path: string; headers: Record<string, string | string[] | undefined>; query: URLSearchParams },
): Promise<{ status: number; body: unknown } | null> {
  if (req.method !== "GET" || !req.path.startsWith("/api/v1/marketplace/v1/")) return null;
  if (!verifyPlansAdmin({ ...req, path: req.path.split("?")[0]! })) {
    return plansAdminCred(process.env) ? { status: 401, body: { code: "HMAC_REJECTED" } } : { status: 404, body: { code: "NOT_FOUND" } };
  }
  const market = (req.query.get("market") ?? "EG").trim().toUpperCase();
  const asOf = new Date();
  if (req.path.startsWith("/api/v1/marketplace/v1/billing-subscriptions")) {
    const rows = await db.system(async (c) =>
      (await c.query(
        `select s.org_id, s.status, s.billing_interval, o.market_code, o.edition,
                s.current_period_start, s.current_period_end, s.auto_renew, s.downgraded_to_lite_at,
                p.amount_minor, p.currency
         from org_subscriptions s
         join organizations o on o.id = s.org_id
         left join lateral (
           select amount_minor, currency from plan_prices
           where edition = o.edition and market_code = o.market_code and billing_interval = s.billing_interval
             and valid_from <= now() and (valid_to is null or valid_to > now())
           order by valid_from desc limit 1
         ) p on true
         where o.market_code = $1`,
        [market],
      )).rows as Record<string, unknown>[]);
    const facts: RadiologyOrgBillingFact[] = rows.map((r) => ({
      orgId: String(r.org_id),
      externalOrgId: null,
      subscriptionId: String(r.org_id),
      status: String(r.status),
      interval: String(r.billing_interval),
      edition: String(r.edition),
      marketCode: String(r.market_code),
      currentPeriodStart: r.current_period_start ? new Date(r.current_period_start as string).toISOString() : null,
      currentPeriodEnd: r.current_period_end ? new Date(r.current_period_end as string).toISOString() : null,
      autoRenew: Boolean(r.auto_renew),
      downgradedToLiteAt: r.downgraded_to_lite_at ? new Date(r.downgraded_to_lite_at as string).toISOString() : null,
      planPriceAmount: r.amount_minor != null ? (Number(r.amount_minor) / 100).toFixed(2) : null,
      planPriceCurrency: (r.currency as string) ?? null,
      planPriceVersion: null,
      invoiceRefs: [],
    }));
    return { status: 200, body: assembleRadiologyBillingReadSnapshot({ market, facts, asOf }) };
  }
  if (req.path.startsWith("/api/v1/marketplace/v1/adoption-signals")) {
    const w = Math.min(90, Math.max(1, Math.trunc(Number(req.query.get("windowDays")) || 90)));
    const windowStart = new Date(asOf.getTime() - w * 86_400_000);
    const rows = await db.system(async (c) =>
      (await c.query(
        `select rv.org_id, count(*)::int as cnt, min(rv.signed_at) as first_at, max(rv.signed_at) as last_at
         from report_verifications rv
         join organizations o on o.id = rv.org_id
         where rv.signed_at >= $1 and o.market_code = $2 and rv.version_no = 1
         group by rv.org_id`,
        [windowStart, market],
      )).rows as { org_id: string; cnt: number; first_at: Date; last_at: Date }[]);
    return {
      status: 200,
      body: {
        schema: "kiorly.adoption-signals-snapshot.v1",
        asOf: asOf.toISOString(),
        market,
        windowDays: w,
        guards: { aggregateCountsOnly: true, noPatientOrStaffIdentifiers: true },
        signals: rows.map((r) => ({
          schema: "kiorly.adoption-signal.v1",
          canonicalOrgId: r.org_id,
          localOrgId: r.org_id,
          vertical: "RADIOLOGY",
          workflowKind: "RADIOLOGY_STUDY_COMPLETED",
          firstWorkflowOn: utcDay(new Date(r.first_at)),
          lastWorkflowOn: utcDay(new Date(r.last_at)),
          workflowsInWindow: r.cnt,
          windowDays: w,
        })),
      },
    };
  }
  return { status: 404, body: { code: "NOT_FOUND" } };
}