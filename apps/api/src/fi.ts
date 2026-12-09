// Radiology's side of the shared Financial Intelligence and Business Action Center contract (@kiorex/engines). Read only over the ledger and the
// operational tables; money in integer minor units. A source is complete only when every record of that kind is answered with an amount, otherwise
// partial or not given, never zero. Record ids only: no patient names, no clinical content. Launch-locked flag, OFF.
import { randomUUID } from "node:crypto";
import { fiActionCenter, fiActionStore, fiCommandCenter, fiDetectors, type fiMetrics } from "@kiorex/engines";
import { DomainError } from "@kiorly/radiology-domain";
import type { Principal } from "./auth.ts";
import type { Deps } from "./deps.ts";
import type { Tx } from "./db.ts";
import { flagOn } from "./pacs-integration.ts";
import { getConfig } from "./setup.ts";

export const FI_FLAG = "radiology.financial_intelligence";
const CURRENCY = "EGP";
const MAX = 5000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PERFORMED = ["ACQUIRED", "TRANSFER_FAILED", "STUDY_HOLD", "IMAGES_RECEIVED", "QC_PASSED", "QC_FAILED"];
type Row = Record<string, any>;
type Query = { from?: string; to?: string; branch?: string; locale?: string };
const day = (v: unknown) => new Date(v as string).toISOString().slice(0, 10);

/** The permissions a session holds here: figures and follow-up for finance, approving and assigning for the department's administrator. */
export const fiPermissions = (p: Principal): fiActionCenter.Permission[] => [
  ...(p.permissions.includes("radiology.finance.view") ? ["fi.view", "fi.action.investigate", "fi.action.execute", "fi.action.verify"] as const : []),
  ...(p.permissions.includes("radiology.admin") ? ["fi.action.approve", "fi.action.assign"] as const : []),
];

export function fiApi(d: Deps) {
  const { db } = d;
  const store = new fiActionStore.PgActionStore((orgId, fn) => db.tenant(orgId, (c) => fn((text, params) => c.query(text, params) as never)));

  /** The viewer comes from the authenticated session only. Money is organisation-wide, so a person limited to departments is not shown it. */
  async function gate(p: Principal, permission: fiActionCenter.Permission) {
    if (!(await db.tenant(p.orgId, (c) => flagOn(c, p.orgId, FI_FLAG)))) throw new DomainError("FEATURE_DISABLED", `${FI_FLAG} is off for this organisation`);
    if (!fiPermissions(p).includes(permission)) throw new DomainError("FORBIDDEN", `missing ${permission}`);
    if (p.departmentIds !== "*") throw new DomainError("DEPARTMENT_FORBIDDEN", "the business view covers whole branches");
  }
  async function scopeOf(p: Principal, q: Query) {
    const to = q.to || d.now().slice(0, 10), from = q.from || `${to.slice(0, 8)}01`;
    if (!DAY.test(from) || !DAY.test(to) || from > to || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) throw new DomainError("DATE_INVALID", "from and to must be YYYY-MM-DD, from not after to");
    if (q.branch && !(await db.tenant(p.orgId, (c) => c.query("select 1 from branches where id=$1 and org_id=$2", [q.branch, p.orgId]))).rows.length) throw new DomainError("NOT_FOUND", "branch");
    return { orgRef: p.orgId, currency: CURRENCY, from, to, ...(q.branch ? { branchRef: q.branch } : {}) };
  }

  async function facts(c: Tx, s: fiMetrics.FiScope) {
    const a = `${s.from}T00:00:00Z`, b = `${s.to}T23:59:59.999Z`, br = s.branchRef ?? null, asOf = d.now();
    const rows = async (sql: string, args: unknown[] = [a, b, br]) => (await c.query(sql, args)).rows as Row[];
    const out: fiMetrics.FiFact[] = [];
    const add = (kind: fiMetrics.FactKind, amountMinor: number, on: unknown, sourceType: string, sourceId: string, branchRef: string | null, currency = CURRENCY) => {
      if (amountMinor > 0) out.push({ kind, amountMinor, currency, orgRef: s.orgRef, ...(branchRef ? { branchRef } : {}), occurredOn: day(on), sourceType, sourceId });
    };
    const full = (list: Row[]): fiMetrics.SourceCoverage => ({ status: list.length > MAX ? "partial" : "complete", asOf });

    const charges = await rows(`select x.id, x.amount_minor, x.created_at, b.branch_id from charge_items x join bookings b on b.id=x.booking_id
      where x.status<>'VOIDED' and x.created_at between $1 and $2 and ($3::text is null or b.branch_id=$3) limit ${MAX + 1}`);
    for (const r of charges) add("REVENUE_BOOKED", Number(r.amount_minor), r.created_at, "charge_item", r.id, r.branch_id);

    // money in and out comes from the append-only ledger; a charge or booking names the branch
    const money = await rows(`select l.id, l.currency, l.created_at, l.amount_minor, (l.debit_account like 'CASH:%' or l.debit_account like 'PSP:%') as money_in, b.branch_id
      from ledger_entries l left join charge_items x on l.source_type='charge' and x.id=l.source_id left join bookings b on b.id=coalesce(x.booking_id, case when l.source_type='booking' then l.source_id end)
      where (l.debit_account like 'CASH:%' or l.debit_account like 'PSP:%' or l.credit_account like 'CASH:%' or l.credit_account like 'PSP:%')
        and l.created_at between $1 and $2 and ($3::text is null or b.branch_id=$3) limit ${MAX + 1}`);
    for (const r of money) add(r.money_in ? "PAYMENT_COLLECTED" : "REFUND", Number(r.amount_minor), r.created_at, "ledger_entry", String(r.id), r.branch_id, r.currency);

    const coverage: fiMetrics.Coverage = {
      REVENUE_BOOKED: full(charges), PAYMENT_COLLECTED: full(money), REFUND: full(money),
      // the product has no discount: a charge is the list price or it is voided
      DISCOUNT: { status: "complete", asOf },
    };

    const tracksStock = (await rows("select 1 from stock_items where org_id=$1 limit 1", [s.orgRef])).length > 0;
    if (tracksStock) {
      const used = await rows(`select m.seq, abs(m.qty) qty, i.unit_cost_minor, m.procedure_ref, m.at, e.branch_id from stock_movements m join stock_items i on i.org_id=m.org_id and i.sku=m.sku
        left join exams e on e.id=m.procedure_ref where m.org_id=$4 and m.kind='CONSUME' and m.at between $1 and $2 and ($3::text is null or e.branch_id=$3) limit ${MAX + 1}`, [a, b, br, s.orgRef]);
      let known = 0;
      for (const r of used) if (Number(r.unit_cost_minor) > 0) { known++; add("DIRECT_COST", Number(r.unit_cost_minor) * Number(r.qty), r.at, "stock_movement", String(r.seq), r.branch_id); }
      // an examination with nothing recorded as used leaves the cost only partly known
      const unrecorded = Number((await rows(`select count(*)::int n from exams e where e.state = any($4) and e.created_at between $1 and $2 and ($3::text is null or e.branch_id=$3)
        and not exists (select 1 from stock_movements m where m.org_id=$5 and m.kind='CONSUME' and m.procedure_ref=e.id)`, [a, b, br, PERFORMED, s.orgRef]))[0]!.n);
      const lines = used.length + unrecorded;
      coverage.DIRECT_COST = lines === known && used.length <= MAX ? { status: "complete", asOf } : { status: "partial", asOf, knownBps: lines ? Math.floor((known / lines) * 10_000) : 0 };
    }

    // open items are a snapshot of now: they cannot be restated for a past date
    if (s.to >= asOf.slice(0, 10)) {
      const patient = await rows(`select x.booking_id, b.branch_id, x.charged - coalesce(p.paid_minor - p.refunded_minor, 0) amount_minor from
          (select booking_id, sum(amount_minor) charged from charge_items where status<>'VOIDED' and payer='SELF' group by booking_id) x
          join bookings b on b.id=x.booking_id left join payments p on p.booking_id=x.booking_id
          where x.charged - coalesce(p.paid_minor - p.refunded_minor, 0) > 0 and ($1::text is null or b.branch_id=$1) limit ${MAX + 1}`, [br]);
      for (const r of patient) add("RECEIVABLE_OPEN", Number(r.amount_minor), `${s.to}T00:00:00Z`, "booking", r.booking_id, r.branch_id);
      // a claim does not name a branch, so a branch view holds the patients' part only
      const claims = br ? [] : await rows("select id, data from insurance_claims where org_id=$1 and status in ('SUBMITTED','IN_REVIEW','APPROVED','PARTIALLY_APPROVED') limit " + (MAX + 1), [s.orgRef]);
      for (const r of claims) add("RECEIVABLE_OPEN", Math.max(0, Number(r.data.approvedMinor ?? r.data.totalMinor) - Number(r.data.paidMinor ?? 0)), `${s.to}T00:00:00Z`, "insurance_claim", r.id, null, r.data.currency);
      coverage.RECEIVABLE_OPEN = br || patient.length > MAX || claims.length > MAX ? { status: "partial", asOf } : { status: "complete", asOf };
    }
    return { facts: out, coverage };
  }

  async function detectorInput(c: Tx, s: fiMetrics.FiScope): Promise<fiDetectors.DetectorInput> {
    const a = `${s.from}T00:00:00Z`, b = `${s.to}T23:59:59.999Z`, br = s.branchRef ?? null;
    const rows = async (sql: string, args: unknown[]) => (await c.query(sql, args)).rows as Row[];
    const exams = await rows(`select e.id, e.branch_id, e.created_at, k.service_id, x.id charge_id, x.amount_minor, x.status, x.void_reason from exams e join bookings k on k.id=e.booking_id
      left join charge_items x on x.exam_id=e.id where e.state = any($4) and e.created_at between $1 and $2 and ($3::text is null or e.branch_id=$3) limit ${MAX}`, [a, b, br, PERFORMED]);
    const refunds = await rows(`select l.id, l.amount_minor, p.id payment_id, p.paid_minor, k.branch_id from ledger_entries l join payments p on p.booking_id=l.source_id join bookings k on k.id=p.booking_id
      where l.kind='REFUND' and l.source_type='booking' and l.created_at between $1 and $2 and ($3::text is null or k.branch_id=$3) limit ${MAX}`, [a, b, br]);
    const adjusted = br ? [] : await rows(`select m.seq, m.sku, m.qty, m.reason, m.kind, i.unit_cost_minor from stock_movements m join stock_items i on i.org_id=m.org_id and i.sku=m.sku
      where m.org_id=$3 and m.kind in ('ADJUST','EXPIRE') and m.qty<0 and m.at between $1 and $2 limit ${MAX}`, [a, b, s.orgRef]);
    const cap = Number((await getConfig<{ minutesPerEquipmentPerDay?: number }>(c, s.orgRef, "capacity", {})).minutesPerEquipmentPerDay);
    const days = Math.round((Date.parse(s.to) - Date.parse(s.from)) / 86_400_000) + 1;
    const machines: Row[] = cap > 0 ? await rows(`select q.id, q.branch_id, coalesce(sum(extract(epoch from (upper(t.during)-lower(t.during)))/60),0)::bigint minutes from equipment q
        left join equipment_slots t on t.equipment_id=q.id and t.active and t.booking_id not like 'downtime:%' and t.booking_id not like 'hold:%' and lower(t.during) between $1 and $2
        where q.status<>'RETIRED' and ($3::text is null or q.branch_id=$3) group by q.id, q.branch_id`, [a, b, br]) : [];
    return {
      performedServices: exams.map((e) => ({ ref: { sourceType: "exam", sourceId: e.id }, branchRef: e.branch_id, serviceCode: e.service_id, performedOn: day(e.created_at),
        ...(e.charge_id && e.status !== "VOIDED" ? { invoiceRef: e.charge_id, expectedPriceMinor: Number(e.amount_minor) } : {}), ...(e.status === "VOIDED" ? { nonBillableReason: e.void_reason ?? "voided" } : {}) })),
      refunds: refunds.map((r) => ({ ref: { sourceType: "ledger_entry", sourceId: String(r.id) }, branchRef: r.branch_id, paymentId: r.payment_id, amountMinor: Number(r.amount_minor), paymentAmountMinor: Number(r.paid_minor) })),
      inventoryAdjustments: adjusted.map((m) => ({ ref: { sourceType: "stock_movement", sourceId: String(m.seq) }, itemRef: m.sku, quantity: Number(m.qty), reason: m.reason ?? m.kind, unitCostMinor: Number(m.unit_cost_minor) > 0 ? Number(m.unit_cost_minor) : null })),
      resources: machines.map((m) => ({ ref: { sourceType: "equipment", sourceId: m.id as string }, resourceRef: m.id as string, availableMinutes: cap * days, usedMinutes: Number(m.minutes) })),
    };
  }

  const adapter = (p: Principal, branchRef?: string): fiCommandCenter.FiAdapter => ({
    product: "radiology",
    facts: (s) => db.tenant(p.orgId, (c) => facts(c, s)),
    detectorInput: (s) => db.tenant(p.orgId, (c) => detectorInput(c, s)),
    actions: async () => (await store.list(p.orgId)).filter((x) => !branchRef || x.branchRef === branchRef),
  });

  async function fiCommandCenterView(p: Principal, q: Query = {}) {
    await gate(p, "fi.view");
    const scope = await scopeOf(p, q);
    return fiCommandCenter.buildCommandCenter(adapter(p, scope.branchRef), { orgRef: p.orgId, permissions: fiPermissions(p) }, scope, q.locale === "ar" ? "ar" : "en");
  }

  /** Runs the rules and files one action per finding (idempotent), then records escalations. */
  async function file(orgId: string, scope: fiMetrics.FiScope) {
    const input = await db.tenant(orgId, (c) => detectorInput(c, scope));
    const found = fiDetectors.runDetectors({ orgRef: orgId, currency: scope.currency, asOf: scope.to }, input);
    const now = d.now(); let created = 0;
    for (const f of found.findings) if ((await store.detect(orgId, f, { id: randomUUID(), now })).created) created++;
    return { findings: found.findings.length, created, escalated: await store.escalateOverdue(orgId, now), notChecked: found.notChecked };
  }
  async function fiRefresh(p: Principal, q: Query = {}) {
    await gate(p, "fi.action.investigate");
    return file(p.orgId, await scopeOf(p, { from: q.from, to: q.to }));
  }
  async function fiDailyTick() {
    const to = d.now().slice(0, 10), from = new Date(Date.parse(to) - 30 * 86_400_000).toISOString().slice(0, 10);
    const orgs = (await db.system((c) => c.query("select id from organizations"))).rows as Row[];
    let run = 0;
    for (const o of orgs) {
      if (!(await db.tenant(o.id, (c) => flagOn(c, o.id, FI_FLAG)))) continue;
      await file(o.id, { orgRef: o.id, currency: CURRENCY, from, to }); run++;
    }
    return { organisations: run };
  }

  async function fiActions(p: Principal) { await gate(p, "fi.view"); return { items: await store.list(p.orgId) }; }
  async function fiActionEvents(p: Principal, id: string) {
    await gate(p, "fi.view");
    if (!(await store.get(p.orgId, id))) throw new DomainError("NOT_FOUND", "action");
    return { events: await store.events(p.orgId, id) };
  }

  async function fiActionCommand(p: Principal, id: string, body: { command?: fiActionCenter.Command; expectedVersion?: unknown }) {
    await gate(p, "fi.view");
    const command = body?.command, version = body?.expectedVersion;
    if (!command || typeof command.type !== "string" || !Number.isInteger(version)) throw new DomainError("INVALID_INPUT", "command and expectedVersion are required");
    if (command.type === "assign" && command.assigneeId !== p.userId
      && !(await db.tenant(p.orgId, (c) => c.query("select 1 from staff_links where org_id=$1 and id=$2 and status='ACTIVE'", [p.orgId, command.assigneeId]))).rows.length) throw new DomainError("INVALID_INPUT", "assignee is not active staff of this organisation");
    try {
      // the engine checks the permission each command needs, maker-checker, the legal step and the version
      return await store.run(p.orgId, id, command, { id: p.userId, orgRef: p.orgId, permissions: fiPermissions(p) }, d.now(), version as number);
    } catch (e) {
      if (!(e instanceof fiActionCenter.ActionError)) throw e;
      const code = ["WRONG_ORGANISATION", "WRONG_BRANCH", "NOT_ASSIGNEE", "EXECUTOR_CANNOT_VERIFY"].includes(e.code) ? "FORBIDDEN" : e.code === "MAKER_CANNOT_CHECK" ? "FOUR_EYES_REQUIRED" : e.code === "ILLEGAL_TRANSITION" ? "INVALID_TRANSITION" : e.code;
      throw new DomainError(code as never, e.message);
    }
  }
  return { fiCommandCenter: fiCommandCenterView, fiRefresh, fiDailyTick, fiActions, fiActionEvents, fiActionCommand };
}
