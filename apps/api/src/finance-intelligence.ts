// Financial Intelligence and Command Center read models (V4.2). Read only, computed on request from the ledger and the operational tables.
// Every metric says its formula, basis, currency, period, source, freshness, whether it is ACTUAL / ESTIMATED / UNKNOWN, how much of the input is known,
// and where to drill down. A missing input makes the value unknown (null), never zero. Money is in integer minor units. No patient names.
import { rateFor, type CostInputs } from "./cost-inputs.ts";
import { applyLayout, toLayout } from "./layout.ts";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import type { Deps } from "./deps.ts";
import type { Tx } from "./db.ts";
import { getConfig } from "./setup.ts";

/** Safety items a person may move but never hide. */
const MANDATORY_TILES = ["identityOrSafetyHold", "criticalUnacknowledged"];

export type Basis = "ledger" | "cash" | "open_items" | "claims" | "estimate" | "operational";
export interface Metric {
  id: string; value: number | null; unit: "money_minor" | "count" | "minutes" | "percent_bps"; currency: string | null;
  basis: Basis; kind: "ACTUAL" | "ESTIMATED" | "UNKNOWN"; formula: string; source: string;
  period: { from: string; to: string } | { asOf: string }; freshness: string | null;
  coverage: { known: number; total: number };
  /** The part that is known when the whole is not. Never to be shown as the value. */
  knownPartMinor?: number;
}
export const DRILLDOWNS = ["revenue.booked", "cash.collected", "receivables.patient", "receivables.insurance", "cost.consumables", "equipment.utilisation"] as const;
export type DrillId = (typeof DRILLDOWNS)[number];

type Row = Record<string, any>;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 5000;
/** The product prices, charges and takes payment in one currency today. */
const CURRENCY = "EGP";
const OPEN_CLAIM = ["SUBMITTED", "IN_REVIEW", "APPROVED", "PARTIALLY_APPROVED"];
const newest = (xs: unknown[]) => { const t = Math.max(0, ...xs.map((x) => (x ? Date.parse(String(x instanceof Date ? x.toISOString() : x)) : 0))); return t ? new Date(t).toISOString() : null; };
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export function financeIntelligenceApi(d: Deps) {
  const { db } = d;
  function range(q: { from?: string; to?: string }) {
    const to = q.to || d.now().slice(0, 10), from = q.from || `${to.slice(0, 8)}01`;
    if (!DAY.test(from) || !DAY.test(to) || from > to || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) throw new DomainError("DATE_INVALID", "from and to must be YYYY-MM-DD, from not after to");
    return { from, to, a: `${from}T00:00:00Z`, b: `${to}T23:59:59.999Z` };
  }
  type Range = ReturnType<typeof range>;

  /** Each source returns the rows behind a figure and the figure, so the number and its drill-down cannot disagree. */
  async function sources(c: Tx, orgId: string, r: Range) {
    const ledger = (where: string) => c.query(`select posting_key, kind, source_type, source_id, created_at,
        case when ${where.replaceAll("ACC", "debit_account")} then amount_minor else -amount_minor end amount_minor
      from ledger_entries where currency=$3 and (${where.replaceAll("ACC", "debit_account")} or ${where.replaceAll("ACC", "credit_account")}) and created_at between $1 and $2 order by created_at desc, id desc limit ${MAX_ROWS + 1}`, [r.a, r.b, CURRENCY]).then((x) => x.rows as Row[]);
    // revenue is credit-positive, cash debit-positive
    const revenue = (await ledger("ACC='REVENUE'")).map((x): Row & { amount_minor: number } => ({ ...x, amount_minor: -Number(x.amount_minor) }));
    const cash = (await ledger("(ACC like 'CASH:%' or ACC like 'PSP:%')")).map((x): Row & { amount_minor: number } => ({ ...x, amount_minor: Number(x.amount_minor) }));
    const otherCurrency = Number((await c.query("select count(*)::int n from ledger_entries where currency<>$3 and created_at between $1 and $2", [r.a, r.b, CURRENCY])).rows[0].n);
    const patient = (await c.query(`select x.booking_id, x.charged - coalesce(p.paid_minor - p.refunded_minor, 0) amount_minor, x.last_at from
        (select booking_id, sum(amount_minor) charged, max(created_at) last_at from charge_items where status<>'VOIDED' and payer='SELF' group by booking_id) x
        left join payments p on p.booking_id=x.booking_id where x.charged - coalesce(p.paid_minor - p.refunded_minor, 0) > 0 order by x.last_at desc limit ${MAX_ROWS + 1}`)).rows as Row[];
    const insurerCharges = (await c.query("select count(*)::int n from charge_items where status<>'VOIDED' and payer='INSURANCE'")).rows[0].n as number;
    const claims = (await c.query("select id, status, data, updated_at from insurance_claims where org_id=$1 and status = any($2) order by updated_at desc limit " + (MAX_ROWS + 1), [orgId, OPEN_CLAIM])).rows
      .filter((x) => x.data.currency === CURRENCY)
      .map((x) => ({ claim_id: x.id as string, status: x.status as string, agreed: x.data.approvedMinor !== undefined, amount_minor: Math.max(0, Number(x.data.approvedMinor ?? x.data.totalMinor) - Number(x.data.paidMinor ?? 0)), updated_at: x.updated_at }));
    const otherClaims = Number((await c.query("select count(*)::int n from insurance_claims where org_id=$1 and status = any($2) and data->>'currency' <> $3", [orgId, OPEN_CLAIM, CURRENCY])).rows[0].n);
    const used = (await c.query(`select m.seq, m.sku, abs(m.qty) qty, i.unit_cost_minor, m.procedure_ref exam_id, m.at from stock_movements m join stock_items i on i.org_id=m.org_id and i.sku=m.sku
        where m.org_id=$1 and m.kind='CONSUME' and m.at between $2 and $3 order by m.at desc limit ${MAX_ROWS + 1}`, [orgId, r.a, r.b])).rows
      .map((x) => ({ movement: String(x.seq), sku: x.sku as string, qty: Number(x.qty), exam_id: x.exam_id as string | null, amount_minor: Number(x.unit_cost_minor) > 0 ? Number(x.unit_cost_minor) * Number(x.qty) : null, at: x.at }));
    const tracksStock = (await c.query("select 1 from stock_items where org_id=$1 limit 1", [orgId])).rows.length > 0;
    return { revenue, cash, otherCurrency, patient, insurerCharges, claims, otherClaims, used, tracksStock };
  }

  // the first of the machine's modalities that has its own rate, else the default; no rate means unknown, never zero
  const downtimeCost = (rates: Record<string, number> | undefined, modalities: string[] | null, minutes: number): number | null => {
    const rate = rateFor(rates, (modalities ?? []).find((m) => rates && Object.hasOwn(rates, m)) ?? null);
    return rate === null ? null : Math.round((rate * minutes) / 60);
  };

  async function utilisation(c: Tx, orgId: string, r: Range) {
    const cap = await getConfig<{ minutesPerEquipmentPerDay?: number }>(c, orgId, "capacity", {});
    const machines = (await c.query("select id, name, modalities from equipment where status<>'RETIRED' order by name")).rows as Row[];
    const booked = (await c.query(`select equipment_id, sum(extract(epoch from (upper(during)-lower(during)))/60)::bigint minutes, max(upper(during)) last_at from equipment_slots
        where active and booking_id not like 'downtime:%' and booking_id not like 'hold:%' and lower(during) between $1 and $2 group by equipment_id`, [r.a, r.b])).rows as Row[];
    // time a machine was blocked as out of service; costed only where the centre set its own hourly rate
    const rates = (await getConfig<CostInputs>(c, orgId, "cost_inputs", {})).downtimeCostPerHourMinor;
    const down = (await c.query(`select equipment_id, sum(extract(epoch from (upper(during)-lower(during)))/60)::bigint minutes from equipment_slots
        where active and booking_id like 'downtime:%' and lower(during) between $1 and $2 group by equipment_id`, [r.a, r.b])).rows as Row[];
    const days = Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000) + 1;
    const perMachine = Number(cap.minutesPerEquipmentPerDay) > 0 ? Number(cap.minutesPerEquipmentPerDay) * days : null;
    return {
      freshness: newest(booked.map((x) => x.last_at)),
      rows: machines.map((m) => { const mins = Number(booked.find((x) => x.equipment_id === m.id)?.minutes ?? 0); return { equipment_id: m.id as string, name: m.name as string, booked_minutes: mins, downtime_minutes: Number(down.find((x) => x.equipment_id === m.id)?.minutes ?? 0), downtime_cost_minor: downtimeCost(rates, m.modalities as string[] | null, Number(down.find((x) => x.equipment_id === m.id)?.minutes ?? 0)), available_minutes: perMachine, utilisation_bps: perMachine ? Math.round((mins / perMachine) * 10_000) : null }; }),
    };
  }

  function metrics(s: Awaited<ReturnType<typeof sources>>, u: Awaited<ReturnType<typeof utilisation>>, r: Range): Metric[] {
    const period = { from: r.from, to: r.to }, asOf = { asOf: d.now() };
    const money = (id: string, basis: Basis, formula: string, source: string, rows: { amount_minor: number }[], at: unknown[], p: Metric["period"], unknownWhen = false, estimated = false): Metric => {
      const truncated = rows.length > MAX_ROWS, known = sum(rows.map((x) => x.amount_minor));
      const unknown = truncated || unknownWhen;
      return { id, value: unknown ? null : known, unit: "money_minor", currency: CURRENCY, basis, kind: unknown ? "UNKNOWN" : estimated ? "ESTIMATED" : "ACTUAL", formula, source, period: p, freshness: newest(at), coverage: { known: rows.length, total: rows.length }, ...(unknown ? { knownPartMinor: known } : {}) };
    };
    const priced = s.used.filter((x) => x.amount_minor !== null) as { amount_minor: number }[];
    const cost: Metric = { ...money("cost.consumables", "estimate", "Quantity used × the item's current unit cost; unknown when the centre records no stock. Contrast and consumables only: no staff, equipment or overhead cost.", "stock_movements, stock_items", priced, s.used.map((x) => x.at), period, !s.tracksStock || priced.length < s.used.length, true), coverage: { known: priced.length, total: s.used.length } };
    const revenue = money("revenue.booked", "ledger", "Charges posted minus voided charges, by posting date (UTC days).", "ledger_entries", s.revenue, s.revenue.map((x) => x.created_at), period, s.otherCurrency > 0);
    const marginKnown = revenue.value !== null && cost.value !== null;
    const margin: Metric = { id: "margin.after_consumables", value: marginKnown ? revenue.value! - cost.value! : null, unit: "money_minor", currency: CURRENCY, basis: "estimate", kind: marginKnown ? "ESTIMATED" : "UNKNOWN", formula: "Booked revenue minus consumables used. Not profit: staff, equipment, reading fees and overhead are not recorded.", source: "ledger_entries, stock_movements", period, freshness: newest([revenue.freshness, cost.freshness]), coverage: cost.coverage };
    const insurance = money("receivables.insurance", "claims", "Open claims: the agreed amount, or the claimed amount while the payer has not answered, minus payments. Insurer charges not yet claimed are not included.", "insurance_claims", s.claims, s.claims.map((x) => x.updated_at), asOf, s.otherClaims > 0, s.claims.some((x) => !x.agreed));
    const patientRows = s.patient.map((x) => ({ amount_minor: Number(x.amount_minor) }));
    const withBooked = u.rows.filter((x) => x.available_minutes !== null);
    const util: Metric = { id: "equipment.utilisation", value: withBooked.length ? Math.round((sum(withBooked.map((x) => x.booked_minutes)) / sum(withBooked.map((x) => x.available_minutes!))) * 10_000) : null, unit: "percent_bps", currency: null, basis: "operational", kind: withBooked.length ? "ESTIMATED" : "UNKNOWN",
      formula: "Booked minutes ÷ (configured opening minutes per machine per day × days). Downtime is not subtracted.", source: "equipment_slots, equipment, config capacity", period, freshness: u.freshness, coverage: { known: withBooked.length, total: u.rows.length } };
    return [
      revenue,
      money("cash.collected", "cash", "Cash and online payments received minus refunds, by posting date (UTC days).", "ledger_entries", s.cash, s.cash.map((x) => x.created_at), period, s.otherCurrency > 0),
      money("receivables.patient", "open_items", "Per booking, self-pay charges minus net payments, where positive.", "charge_items, payments", patientRows, s.patient.map((x) => x.last_at), asOf),
      insurance, cost, margin, util,
    ];
  }

  async function financeIntelligence(p: Principal, q: { from?: string; to?: string } = {}) {
    requirePermission(p, "radiology.finance.view"); const r = range(q);
    return db.tenant(p.orgId, async (c) => {
      const s = await sources(c, p.orgId, r);
      return { from: r.from, to: r.to, generatedAt: d.now(), currency: CURRENCY, insurerChargeLines: s.insurerCharges, metrics: metrics(s, await utilisation(c, p.orgId, r), r), drilldowns: DRILLDOWNS };
    });
  }
  /**
   * Booked revenue less consumables by examination, branch or payer (V4.3 64). A group with an unpriced consumable, or an organisation
   * that records no stock, shows revenue and no margin. Not profit: staff, equipment, reading fees and overhead are not recorded.
   */
  async function financeProfitability(p: Principal, q: { by?: string; from?: string; to?: string } = {}) {
    requirePermission(p, "radiology.finance.view"); const r = range(q), by = q.by ?? "examination";
    if (by !== "examination" && by !== "branch" && by !== "payer") throw new DomainError("INVALID_INPUT", "by is examination, branch or payer");
    return db.tenant(p.orgId, async (c) => {
      const s = await sources(c, p.orgId, r);
      const charges = (await c.query(`select x.exam_id, x.code, x.description, x.payer, x.amount_minor, b.branch_id, br.name branch_name, e.modality from charge_items x left join exams e on e.id=x.exam_id
          join bookings b on b.id=x.booking_id left join branches br on br.id=b.branch_id where x.status<>'VOIDED' and x.created_at between $1 and $2 limit ${MAX_ROWS + 1}`, [r.a, r.b])).rows as Row[];
      const rows = new Map<string, { key: string; name: string; examinations: number; revenueMinor: number; knownCostMinor: number; unpriced: number; fee: number | null; equipment: number | null }>();
      const rates = await getConfig<CostInputs>(c, p.orgId, "cost_inputs", {}), counted = new Set<string>();
      for (const x of charges) {
        const [key, name] = by === "examination" ? [x.code, x.description] : by === "branch" ? [x.branch_id, x.branch_name ?? x.branch_id] : [x.payer, x.payer];
        const row = rows.get(key) ?? rows.set(key, { key, name, examinations: 0, revenueMinor: 0, knownCostMinor: 0, unpriced: 0, fee: 0, equipment: 0 }).get(key)!;
        // an examination with several charge lines is costed once
        if (!counted.has(String(x.exam_id))) {
          counted.add(String(x.exam_id));
          const fee = rateFor(rates.readingFeeMinor, x.modality as string | null), machine = rateFor(rates.equipmentCostMinor, x.modality as string | null);
          row.fee = fee === null || row.fee === null ? null : row.fee + fee; row.equipment = machine === null || row.equipment === null ? null : row.equipment + machine;
        }
        row.examinations += 1; row.revenueMinor += Number(x.amount_minor);
        for (const u of s.used.filter((m) => m.exam_id === x.exam_id)) if (u.amount_minor === null) row.unpriced += 1; else row.knownCostMinor += u.amount_minor;
      }
      return { by, from: r.from, to: r.to, currency: CURRENCY, basis: "charges not voided, less consumables recorded against the examination; reading fee and equipment cost only at the centre's own rates", truncated: charges.length > MAX_ROWS,
        rows: [...rows.values()].map(({ knownCostMinor, unpriced, fee, equipment, ...x }) => { const known = s.tracksStock && !unpriced, marginMinor = known ? x.revenueMinor - knownCostMinor : null; return { ...x, consumableCostMinor: known ? knownCostMinor : null, marginMinor, readingFeeMinor: fee, equipmentCostMinor: equipment, contributionMinor: marginMinor === null || fee === null || equipment === null ? null : marginMinor - fee - equipment }; }).sort((a, b) => b.revenueMinor - a.revenueMinor) };
    });
  }
  async function financeDrilldown(p: Principal, id: string, q: { from?: string; to?: string } = {}) {
    requirePermission(p, "radiology.finance.view"); const r = range(q);
    if (!(DRILLDOWNS as readonly string[]).includes(id)) throw new DomainError("NOT_FOUND", "metric");
    return db.tenant(p.orgId, async (c) => {
      if (id === "equipment.utilisation") return { id, from: r.from, to: r.to, truncated: false, rows: (await utilisation(c, p.orgId, r)).rows };
      const s = await sources(c, p.orgId, r);
      const rows: Row[] = id === "revenue.booked" ? s.revenue : id === "cash.collected" ? s.cash : id === "receivables.patient" ? s.patient : id === "receivables.insurance" ? s.claims : s.used;
      return { id, from: r.from, to: r.to, truncated: rows.length > MAX_ROWS, rows: rows.slice(0, MAX_ROWS) };
    });
  }

  /** Counts of what is waiting now, limited to the departments the person works in. No money and no patient data. */
  async function commandCenter(p: Principal) {
    requirePermission(p, "radiology.view");
    const dep = p.departmentIds === "*" ? null : p.departmentIds;
    return db.tenant(p.orgId, async (c) => {
      const states = (await c.query("select state, count(*)::int n from exams where ($1::text[] is null or department_id = any($1)) group by state", [dep])).rows as Row[];
      const n = (s: string) => Number(states.find((x) => x.state === s)?.n ?? 0);
      const one = async (sql: string, args: unknown[] = []) => Number((await c.query(sql, args)).rows[0].n);
      const tiles = [
        { id: "studiesOnHold", value: n("STUDY_HOLD") },
        { id: "identityOrSafetyHold", value: n("IDENTITY_HOLD") + n("SCREENING_HOLD") },
        { id: "transferFailed", value: n("TRANSFER_FAILED") },
        { id: "criticalUnacknowledged", value: await one("select count(*)::int n from critical_findings f join reports r on r.id=f.report_id join exams e on e.id=r.exam_id where not f.acknowledged and ($1::text[] is null or e.department_id = any($1))", [dep]) },
        { id: "equipmentOutOfService", value: await one("select count(*)::int n from equipment where status in ('OUT_OF_SERVICE','CALIBRATION_LAPSED')") },
        { id: "referralsToBook", value: await one("select count(*)::int n from referral_intake i where i.status='RECEIVED' and (i.valid_until is null or i.valid_until > $1::timestamptz) and not exists (select 1 from referral_intake_links l where l.org_id=i.org_id and l.source=i.source and l.referral_id=i.referral_id)", [d.now()]) },
        { id: "examsToday", value: await one("select count(*)::int n from bookings where state not in ('CANCELLED','REJECTED','RESCHEDULED') and (starts_at at time zone 'Africa/Cairo')::date = ($1::timestamptz at time zone 'Africa/Cairo')::date and ($2::text[] is null or department_id = any($2))", [d.now(), dep]) },
        { id: "awaitingScreening", value: n("AWAITING_SCREENING") },
        { id: "awaitingReport", value: await one("select count(*)::int n from exams e where e.state='QC_PASSED' and not exists (select 1 from reports r join report_versions v on v.report_id=r.id where r.exam_id=e.id and v.state in ('SIGNED','RELEASED')) and ($1::text[] is null or e.department_id = any($1))", [dep]) },
        { id: "archiveTestFailed", value: await one("select count(*)::int n from pacs_connections where enabled and last_test->>'ok' = 'false'") },
      ];
      const saved = (await c.query("select body from command_center_layout where org_id=$1 and user_id=$2 and surface='operations'", [p.orgId, p.userId])).rows[0]?.body;
      return { generatedAt: d.now(), examsByState: Object.fromEntries(states.map((x) => [x.state, x.n])), tiles: applyLayout(tiles, saved, (t) => MANDATORY_TILES.includes(t.id)) };
    });
  }
  /** Order and hiding only; an empty body restores the default. */
  async function saveCommandCenterLayout(p: Principal, body: { order?: unknown; hidden?: unknown } | undefined) {
    const { tiles } = await commandCenter(p);
    let layout;
    try { layout = toLayout(body ?? {}, tiles.map((t) => t.id), MANDATORY_TILES); } catch (e) {
      if (e instanceof RangeError) throw new DomainError("INVALID_INPUT", e.message);
      throw e;
    }
    await db.tenant(p.orgId, async (c) => {
      if (!layout.order.length && !layout.hidden.length) await c.query("delete from command_center_layout where org_id=$1 and user_id=$2 and surface='operations'", [p.orgId, p.userId]);
      else await c.query("insert into command_center_layout(org_id,user_id,surface,body) values($1,$2,'operations',$3) on conflict (org_id,user_id,surface) do update set body=excluded.body, updated_at=now()", [p.orgId, p.userId, JSON.stringify(layout)]);
    });
    return layout;
  }
  return { financeProfitability, financeIntelligence, financeDrilldown, commandCenter, saveCommandCenterLayout };
}
