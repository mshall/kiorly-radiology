// Money and calendar integrity of Radiology's Financial Intelligence source: record currency, the organisation's local days (including
// daylight saving) and no row limit. Synthetic data.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World;
const flagOn = (orgId: string) => w.db.system((c) => c.query("insert into config_versions(org_id,key,version,value,created_by) values($1,'flags',(select coalesce(max(version),0)+1 from config_versions where org_id=$1 and key='flags'),$2,'test')",
  [orgId, JSON.stringify({ enabled: ["radiology.financial_intelligence"], gateEvidence: { "radiology.financial_intelligence": "test fixture" } })]));
before(async () => { w = await createWorld(); });
after(async () => { await w.close(); });
const site = async (label: string): Promise<Site> => { const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label }); await flagOn(s.orgId); return s; };
const metric = (r: any, id: string) => r.sections.howIsBusiness.find((m: any) => m.id === id);
const view = (s: Site, from: string, to: string, extra: object = {}): Promise<any> => w.app.fiCommandCenter(who.admin(s.orgId), { from, to, ...extra });

/** `count` self-pay bookings, each with one charge of 100.00 and its cash received at the same instant. */
async function sell(s: Site, tag: string, count: number, at: string, currency = "EGP") {
  const args = [s.orgId, s.branchId, s.deptId, s.ctService, s.patientKey, `${s.orgId}_${tag}_`, count, at, currency];
  const q = (sql: string, use: number[]) => w.db.system((c) => c.query(sql, use.map((i) => args[i - 1])));
  await q(`insert into bookings(id,org_id,branch_id,department_id,service_id,modality,patient_key,state,state_version,created_at)
    select $6||n,$1,$2,$3,$4,'CT',$5,'CONFIRMED',1,$8::timestamptz from generate_series(1,$7::int) n`, [1, 2, 3, 4, 5, 6, 7, 8]);
  await w.db.system((c) => c.query(`insert into charge_items(id,org_id,booking_id,exam_id,service_id,code,description,amount_minor,created_at)
    select $2||n,$1,$2||n,'x'||$2||n,$5,'CT-HEAD','synthetic',10000,$4::timestamptz from generate_series(1,$3::int) n`, [s.orgId, args[5], count, at, s.ctService]));
  await w.db.system((c) => c.query(`insert into ledger_entries(org_id,posting_key,kind,debit_account,credit_account,amount_minor,currency,source_type,source_id,created_at)
    select $1,k.key||$2||n,k.kind,k.debit,k.credit,10000,$4,k.source,$2||n,$5::timestamptz from generate_series(1,$3::int) n,
    (values ('charge:','CHARGE','RECEIVABLE','REVENUE','charge'), ('cash:','PAYMENT','CASH:DESK','RECEIVABLE','booking')) k(key,kind,debit,credit,source)`, [s.orgId, args[5], count, currency, at]));
}

test("keeps each record's own currency: another currency is never relabelled, and the total says it is incomplete", async () => {
  const s = await site("cur");
  await sell(s, "a", 1, "2026-03-10T09:00:00Z");
  await sell(s, "b", 1, "2026-03-10T09:00:00Z", "USD");
  await w.db.system((c) => c.query("insert into insurance_claims(org_id,id,idempotency_key,patient_key,status,data,updated_at) values($1,'c_nocur','k1',$2,'SUBMITTED',$3,now())", [s.orgId, s.patientKey, JSON.stringify({ totalMinor: 5000 })]));
  const r = await view(s, "2026-03-10", "2026-03-10");
  for (const id of ["FI.REV.BOOKED", "FI.CASH.COLLECTED"]) assert.deepEqual([metric(r, id).valueMinor, metric(r, id).completenessBps, metric(r, id).nature], [10000, 5000, "ESTIMATED"], id);
  const open = await view(s, "2027-01-01", "2027-01-10");
  const ar = metric(open, "FI.AR.OUTSTANDING");
  assert.deepEqual([ar.valueMinor, ar.nature, ar.completenessBps < 10_000], [10000, "ESTIMATED", true], "the booking charged in USD and the claim without a currency are left out");
  await rejectsCode(view(s, "2026-03-10", "2026-03-10", { currency: "USD" }), "INVALID_INPUT");
});

test("books money on the organisation's local day, in winter, summer and across both daylight-saving changes", async () => {
  const s = await site("tz");
  await sell(s, "a", 1, "2026-01-31T22:30:00Z"); // 00:30 on 1 February
  await sell(s, "b", 2, "2026-06-30T21:30:00Z"); // 00:30 on 1 July
  await sell(s, "c", 3, "2026-10-29T21:30:00Z"); // still the 29th: that day has 25 hours
  await sell(s, "d", 4, "2026-04-23T22:00:00Z"); // 01:00 on the 24th, the first instant of a 23-hour day
  const cash = async (from: string, to: string) => metric(await view(s, from, to), "FI.CASH.COLLECTED").valueMinor;
  assert.deepEqual([await cash("2026-01-31", "2026-01-31"), await cash("2026-02-01", "2026-02-01")], [0, 10000]);
  assert.deepEqual([await cash("2026-06-01", "2026-06-30"), await cash("2026-07-01", "2026-07-31")], [0, 20000]);
  assert.deepEqual([await cash("2026-10-29", "2026-10-29"), await cash("2026-10-30", "2026-10-30")], [30000, 0]);
  assert.deepEqual([await cash("2026-04-23", "2026-04-23"), await cash("2026-04-24", "2026-04-24")], [0, 40000]);
  // another market's organisation, its own midnight
  const riyadh = await site("ksa");
  await w.db.system((c) => c.query("update organizations set timezone='Asia/Riyadh' where id=$1", [riyadh.orgId]));
  await sell(riyadh, "a", 1, "2026-01-31T21:30:00Z");
  assert.equal(metric(await view(riyadh, "2026-02-01", "2026-02-01"), "FI.CASH.COLLECTED").valueMinor, 10000);
});

test("totals more than 5000 records in full", async () => {
  const s = await site("big");
  await sell(s, "a", 5201, "2026-05-12T09:00:00Z");
  const r = await view(s, "2026-05-12", "2026-05-12");
  for (const id of ["FI.REV.BOOKED", "FI.CASH.COLLECTED"]) assert.deepEqual([metric(r, id).valueMinor, metric(r, id).completenessBps], [52_010_000, 10_000], id);
  const open = await view(s, "2027-01-01", "2027-01-10");
  assert.deepEqual([metric(open, "FI.AR.OUTSTANDING").valueMinor, metric(open, "FI.AR.OUTSTANDING").completenessBps], [52_010_000, 10_000]);
});

test("direct cost stays partial for a performed examination even when every consumable is priced: reading fees and equipment are not recorded", async () => {
  const s = await site("cost");
  const f = await fullFlow(w, s, { hh: "09", until: "acquired" });
  const day = await w.db.system(async (c) => {
    await c.query("insert into stock_items(org_id,sku,name,unit,tracks_lots,tracks_expiry,min_qty,max_qty,unit_cost_minor) values($1,'GEL','Gel','ml',false,false,0,100,50)", [s.orgId]);
    const at = (await c.query("select created_at from exams where id=$1", [f.examId])).rows[0].created_at as Date;
    await c.query("insert into stock_movements(org_id,lot_id,sku,location_ref,kind,qty,at,by_ref,procedure_ref,idempotency_key) values($1,'l1','GEL','room','CONSUME',-4,$2,'tech',$3,'cost-k1')", [s.orgId, at, f.examId]);
    // the finance view counts the organisation's own local day, so take the exam's day in that zone (not UTC: they differ for two hours a day)
    return (await c.query("select (e.created_at at time zone o.timezone)::date::text d from exams e join organizations o on o.id=e.org_id where e.id=$1", [f.examId])).rows[0].d as string;
  });
  const all = Object.values((await view(s, day, day)).sections).flat() as any[];
  const cost = all.find((m) => m?.id === "FI.COST.DIRECT" || m?.id === "FI.MARGIN.GROSS");
  assert.ok(cost, "a cost-based metric is shown");
  assert.deepEqual([cost.nature, cost.completenessBps < 10_000], ["ESTIMATED", true]);
});

test("simulates from the records, leaves unrecorded drivers to the person, and previews a briefing without sending it", async () => {
  const s = await site("plan");
  await sell(s, "p", 4, "2026-03-10T09:00:00Z");
  const run = (assumptions: object) => w.app.fiSimulate(who.admin(s.orgId), { from: "2026-03-10", to: "2026-03-10" }, { change: { type: "PRICE", priceMinor: 12000 }, assumptions }) as Promise<any>;
  // this site records no stock, so the cost per examination is unknown, not zero
  assert.deepEqual((await run({})).missing, ["capacityUnits", "noShowBps", "variableCostPerUnitMinor", "fixedCostMinor"]);
  const r = await run({ capacityUnits: 10, noShowBps: 0, fixedCostMinor: 5000, variableCostPerUnitMinor: 0 });
  const ahead = (await w.app.fiSimulate(who.admin(s.orgId), { from: "2026-03-10", to: "2026-03-10" }, { change: { type: "PRICE", priceMinor: 12000 }, periods: 2 })) as any;
  assert.deepEqual(ahead.projection.periods.map((p: { month: string }) => p.month), ["2026-03", "2026-04"]);
  // by hand: 4 x 100.00 - 50.00 = 350.00 now; 4 x 120.00 - 50.00 = 430.00 at the new price
  assert.deepEqual([r.status, r.baseline.marginMinor, r.scenario.marginMinor, r.deltaMarginMinor], ["OK", 35000, 43000, 8000]);
  const b = await w.app.fiBriefingPreview(who.admin(s.orgId), { cadence: "weekly", locale: "ar" });
  assert.deepEqual([b.delivery, b.cadence, b.dir], ["NOT_SENT", "weekly", "rtl"]);
  await rejectsCode(run({ capacityUnits: -1 }), "INVALID_INPUT");
});
