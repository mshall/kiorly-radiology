// Gate D (financial integrity) for Radiology charges and payments, at the standard of Pharmacy 067ae44 and Lab 3e66f2a. Checked against the append-only
// ledger_entries rows (recomputed here), the API and the database. D1 nets and API equality, D2 idempotent concurrent posting, D3 reversal symmetry and refund
// bounds, D4 exact decimals, D5 append-only, D6 three seeded runs of ~30 mixed operations, D7 positive control.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World;
const q = async (sql: string, a: unknown[] = []) => (await w.db.system((c) => c.query(sql, a))).rows;
const rng = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
before(async () => { w = await createWorld(); });
after(async () => { await w.close(); });

let slotNo = 0;
async function site(label: string) { const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label }); await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US", "CT"], "walk-ins for Gate D"); return s; }
async function book(s: Site): Promise<string> {
  const day = 12 + Math.floor(slotNo / 12); const min = (slotNo % 12) * 60; slotNo++;
  const start = new Date(Date.UTC(2027, 1, day, 6 + Math.floor(min / 60), min % 60)).toISOString(); const end = new Date(Date.parse(start) + 30 * 60000).toISOString();
  return (await w.app.createBooking(who.reception(s.orgId), { serviceId: s.usService, patientKey: s.patientKey, equipmentId: s.us, start, end })).bookingId;
}
const fin = (s: Site) => ({ ...who.admin(s.orgId), permissions: [...who.admin(s.orgId).permissions, "radiology.finance.view", "radiology.register"] });

/** Every Gate D invariant for one organisation, from the ledger rows, compared with the API and the business rows. */
async function gateD(s: Site): Promise<string[]> {
  const v: string[] = []; const e = await q("select * from ledger_entries where org_id=$1 order by id", [s.orgId]);
  const acct = new Map<string, number>(); const bump = (a: string, x: number) => acct.set(a, (acct.get(a) ?? 0) + x);
  for (const x of e) {
    const amt = Number(x.amount_minor);
    if (!Number.isSafeInteger(amt) || amt <= 0) v.push(`${x.posting_key}: amount ${x.amount_minor}`);
    bump(x.debit_account, amt); bump(x.credit_account, -amt);
    if (x.mirrors_key) {
      const o = e.find((y) => y.posting_key === x.mirrors_key);
      if (!o) v.push(`${x.posting_key} mirrors a missing entry`);
      else if (o.debit_account !== x.credit_account || o.credit_account !== x.debit_account) v.push(`${x.posting_key} does not swap the accounts of ${o.posting_key}`);
      else if (x.kind === "CHARGE_VOID" && Number(o.amount_minor) !== amt) v.push(`${x.posting_key} amount differs from its charge`);
    }
  }
  if ([...acct.values()].reduce((a, b) => a + b, 0) !== 0) v.push("organisation does not net to zero");
  for (const [a, b] of acct) if (a.startsWith("CASH:") && b < 0) v.push(`negative cash account ${a} ${b}`);
  // refunds never exceed the payment they mirror
  for (const p of e.filter((x) => x.kind === "PAYMENT")) { const back = e.filter((x) => x.mirrors_key === p.posting_key).reduce((a, x) => a + Number(x.amount_minor), 0); if (back > Number(p.amount_minor)) v.push(`${p.posting_key}: refunded ${back} > paid ${p.amount_minor}`); }
  // payments: per booking the ledger equals paid - refunded, and the finance API equals the ledger in total
  for (const p of await q("select booking_id, paid_minor, refunded_minor from payments where org_id=$1", [s.orgId])) {
    const dep = e.filter((x) => x.source_type === "booking" && x.source_id === p.booking_id).reduce((a, x) => a + (x.credit_account === "PATIENT_DEPOSITS" ? Number(x.amount_minor) : 0) - (x.debit_account === "PATIENT_DEPOSITS" ? Number(x.amount_minor) : 0), 0);
    if (dep !== Number(p.paid_minor) - Number(p.refunded_minor)) v.push(`booking ${p.booking_id}: ledger ${dep} != paid - refunded ${Number(p.paid_minor) - Number(p.refunded_minor)}`);
    if (dep < 0) v.push(`booking ${p.booking_id}: negative deposit ${dep}`);
  }
  const apiNet = (await w.app.financeSummary(fin(s))).reduce((a: number, r: any) => a + Number(r.net_minor), 0);
  const cash = [...acct].filter(([a]) => a.startsWith("CASH:")).reduce((a, [, b]) => a + b, 0);
  if (apiNet !== cash) v.push(`finance API net ${apiNet} != cash in the ledger ${cash}`);
  // charges: revenue equals the API's live charges; each charge has its posting and a void its mirror
  const charges = await w.app.listCharges(fin(s)) as { id: string; status: string; amount_minor: number | string }[];
  const live = charges.filter((c) => c.status !== "VOIDED").reduce((a, c) => a + Number(c.amount_minor), 0);
  if (-(acct.get("REVENUE") ?? 0) !== live) v.push(`revenue in the ledger ${-(acct.get("REVENUE") ?? 0)} != live charges in the API ${live}`);
  for (const c of charges) {
    const posted = e.filter((x) => x.source_type === "charge" && x.source_id === c.id);
    if (Number(c.amount_minor) > 0 && !posted.some((x) => x.kind === "CHARGE")) v.push(`charge ${c.id}: no posting`);
    if ((c.status === "VOIDED") !== posted.some((x) => x.kind === "CHARGE_VOID")) v.push(`charge ${c.id}: status ${c.status} and void posting disagree`);
  }
  return v;
}

test("D1: an organisation nets to zero, the API equals the entries, and postings are never shared across organisations", async () => {
  const A = await site("rgd1a"), B = await site("rgd1b");
  const fa = await fullFlow(w, A, { hh: "08", until: "acquired" }); const fb = await fullFlow(w, B, { hh: "08", until: "acquired" });
  await w.app.pay(who.reception(A.orgId), fa.bookingId, "CASH", "d1-pay-a"); await w.app.pay(who.reception(B.orgId), fb.bookingId, "DEPOSIT", "d1-pay-b");
  assert.deepEqual(await gateD(A), []); assert.deepEqual(await gateD(B), []);
  assert.deepEqual(await q("select posting_key from ledger_entries group by posting_key having count(distinct org_id) > 1"), []);
  const seen = await w.db.tenant(A.orgId, async (c) => (await c.query("select distinct org_id from ledger_entries")).rows.map((r) => r.org_id)); assert.deepEqual(seen, [A.orgId]);
});

test("D2: six identical payment requests at once post one entry; parallel refunds with one key post once; parallel voids post one mirror", async () => {
  const s = await site("rgd2"); const rec = who.reception(s.orgId); const b = await book(s);
  await Promise.all(Array.from({ length: 6 }, () => w.app.pay(rec, b, "CASH", "d2-same-key").catch((e) => e)));
  assert.equal((await q("select count(*)::int n from ledger_entries where org_id=$1 and kind='PAYMENT'", [s.orgId]))[0].n, 1);
  await Promise.all(Array.from({ length: 5 }, () => w.app.refund(fin(s), b, 1000, "d2-refund-key").catch((e) => e)));
  assert.equal((await q("select count(*)::int n from ledger_entries where org_id=$1 and kind='REFUND'", [s.orgId]))[0].n, 1);
  const f = await fullFlow(w, s, { hh: "09", until: "acquired" }); const ch = (await w.app.listCharges(fin(s)))[0] as { id: string };
  await Promise.all(Array.from({ length: 4 }, () => w.app.voidCharge(fin(s), ch.id, "entered twice").catch((e) => e)));
  assert.equal((await q("select count(*)::int n from ledger_entries where org_id=$1 and kind='CHARGE_VOID'", [s.orgId]))[0].n, 1); void f;
  assert.deepEqual(await gateD(s), []);
});

test("D3: a void mirrors its charge; a refund mirrors its payment; after a deposit and the balance, a full refund goes back through both; never above what was paid", async () => {
  const s = await site("rgd3"); const rec = who.reception(s.orgId);
  await fullFlow(w, s, { hh: "10", until: "acquired" }); const ch = (await w.app.listCharges(fin(s)))[0] as { id: string };
  await w.app.voidCharge(fin(s), ch.id, "wrong service");
  const [c0, c1] = await q("select * from ledger_entries where org_id=$1 and source_type='charge' order by id", [s.orgId]);
  assert.deepEqual([c1.debit_account, c1.credit_account, Number(c1.amount_minor), c1.mirrors_key], [c0.credit_account, c0.debit_account, Number(c0.amount_minor), c0.posting_key]);
  const b = await book(s); await w.app.pay(rec, b, "DEPOSIT", "d3-dep"); await w.app.pay(rec, b, "CASH", "d3-bal");
  const paid = Number((await q("select paid_minor from payments where booking_id=$1", [b]))[0].paid_minor);
  await rejectsCode(w.app.refund(fin(s), b, paid + 1, "d3-too-much"), "REFUND_EXCEEDS_PAID");
  await w.app.refund(fin(s), b, paid, "d3-full");
  const rf = await q("select * from ledger_entries where org_id=$1 and kind='REFUND' order by id", [s.orgId]);
  assert.deepEqual(rf.map((x) => x.credit_account).sort(), ["CASH:CASH", "CASH:DEPOSIT"], "the full refund is split back across the two payments");
  for (const x of rf) { const o = (await q("select * from ledger_entries where posting_key=$1", [x.mirrors_key]))[0]; assert.equal(Number(x.amount_minor), Number(o.amount_minor)); assert.equal(x.credit_account, o.debit_account); }
  assert.deepEqual(await gateD(s), []);
});

test("D4: exact decimal money: an odd amount split into a deposit and the balance sums exactly; refunds of 33.33 + 33.33 + the rest return it exactly; fractions refused", async () => {
  const s = await site("rgd4"); const rec = who.reception(s.orgId);
  await w.db.system((c) => c.query("update services set price_minor=10001 where id=$1", [s.usService]));
  const b = await book(s); await w.app.pay(rec, b, "DEPOSIT", "d4-dep"); await w.app.pay(rec, b, "CASH", "d4-bal");
  const p = (await q("select amount_minor, paid_minor from payments where booking_id=$1", [b]))[0]; assert.equal(Number(p.paid_minor), Number(p.amount_minor));
  const pays = (await q("select amount_minor from ledger_entries where org_id=$1 and kind='PAYMENT' order by id", [s.orgId])).map((x) => Number(x.amount_minor));
  assert.equal(pays.reduce((a, x) => a + x, 0), Number(p.amount_minor), `deposit + balance = ${pays.join(" + ")}`);
  await w.app.refund(fin(s), b, 3333, "d4-r1"); await w.app.refund(fin(s), b, 3333, "d4-r2"); await w.app.refund(fin(s), b, Number(p.amount_minor) - 6666, "d4-r3");
  await rejectsCode(w.app.refund(fin(s), b, 0.5, "d4-frac"), "REFUND_EXCEEDS_PAID");
  assert.equal((await q("select data_type from information_schema.columns where table_name='ledger_entries' and column_name='amount_minor'"))[0].data_type, "bigint");
  assert.deepEqual(await gateD(s), []);
});

test("D5: ledger rows cannot be updated, deleted or truncated (database triggers); a negative amount is refused", async () => {
  await assert.rejects(w.db.system((c) => c.query("update ledger_entries set amount_minor = amount_minor + 1")), /append-only/);
  await assert.rejects(w.db.system((c) => c.query("delete from ledger_entries")), /append-only/);
  await assert.rejects(w.db.system((c) => c.query("truncate ledger_entries")), /append-only/);
  await assert.rejects(w.db.system((c) => c.query("insert into ledger_entries(org_id,posting_key,kind,debit_account,credit_account,amount_minor,currency,source_type,source_id) values('x','x','PAYMENT','CASH:CASH','PATIENT_DEPOSITS',-1,'EGP','booking','x')")));
});

test("D6: three seeded runs of ~30 mixed operations (deposits, payments, online, replays, concurrent duplicates, refunds, charges, voids) keep every invariant", async () => {
  for (const seed of [20261203, 1618033, 1414213]) {
    const s = await site(`rgd6${seed % 89}`); const rec = who.reception(s.orgId); const rand = rng(seed);
    const bookings: string[] = []; for (let i = 0; i < 4; i++) bookings.push(await book(s));
    let ok = 0;
    for (let n = 0; n < 30; n++) {
      const b = bookings[Math.floor(rand() * bookings.length)]!; const pick = rand(); const key = `seed-${seed}-${Math.floor(rand() * 15)}`;
      const p = (await q("select paid_minor, refunded_minor from payments where booking_id=$1", [b]))[0]; const net = Number(p.paid_minor) - Number(p.refunded_minor);
      const run = async () => {
        if (pick < 0.2) return w.app.pay(rec, b, "DEPOSIT", key);
        if (pick < 0.4) return w.app.pay(rec, b, rand() < 0.7 ? "CASH" : "ONLINE", key);
        if (pick < 0.55) return Promise.all([1, 2, 3].map(() => w.app.pay(rec, b, "CASH", `dup-${key}-${n}`)));
        if (pick < 0.8) return w.app.refund(fin(s), b, 1 + Math.floor(rand() * (net + 200)), key);
        if (pick < 0.9) return fullFlow(w, s, { hh: String(8 + (n % 9)).padStart(2, "0"), until: "acquired" }).catch(() => undefined);
        const live = ((await w.app.listCharges(fin(s))) as { id: string; status: string }[]).filter((c) => c.status === "CAPTURED");
        return live.length ? w.app.voidCharge(fin(s), live[Math.floor(rand() * live.length)]!.id, "seeded") : undefined;
      };
      try { await run(); ok++; } catch (e) { assert.ok((e as { code?: string }).code, `seed ${seed} step ${n}: unexpected ${String(e)}`); }
      assert.deepEqual(await gateD(s), [], `seed ${seed} after step ${n}`);
    }
    assert.ok(ok >= 10, `seed ${seed}: only ${ok} operations accepted`);
    assert.ok((await q("select count(*)::int n from ledger_entries where org_id=$1", [s.orgId]))[0].n >= 5);
  }
});

test("D7 positive control: the checker catches a payment with no business fact behind it and a broken mirror", async () => {
  const s = await site("rgdpc"); const b = await book(s); await w.app.pay(who.reception(s.orgId), b, "CASH", "pc-pay");
  assert.deepEqual(await gateD(s), []);
  await w.db.system((c) => c.query("insert into ledger_entries(org_id,posting_key,kind,debit_account,credit_account,amount_minor,currency,source_type,source_id) values($1,'ghost','PAYMENT','CASH:CASH','PATIENT_DEPOSITS',500,'EGP','booking',$2)", [s.orgId, b]));
  const v = await gateD(s); assert.ok(v.some((x) => /ledger .* != paid - refunded/.test(x)) && v.some((x) => /finance API net/.test(x)), JSON.stringify(v));
  const pay = (await q("select posting_key from ledger_entries where org_id=$1 and posting_key like 'payment:%'", [s.orgId]))[0].posting_key;
  await w.db.system((c) => c.query("insert into ledger_entries(org_id,posting_key,kind,debit_account,credit_account,amount_minor,currency,source_type,source_id,mirrors_key) values($1,'bad-refund','REFUND','CASH:CASH','PATIENT_DEPOSITS',1,'EGP','booking',$2,$3)", [s.orgId, b, pay]));
  assert.ok((await gateD(s)).some((x) => /does not swap/.test(x)));
});
