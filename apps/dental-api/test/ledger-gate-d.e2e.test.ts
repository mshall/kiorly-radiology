// Gate D (financial integrity) for Dental billing, at the standard of Pharmacy 067ae44 and Lab 3e66f2a. Everything is checked against the append-only
// ledger_entries rows (recomputed here), the invoice API, and the database. D1 nets and API equality, D2 idempotent concurrent posting, D3 reversal symmetry,
// D4 exact decimals, D5 append-only at the database, D6 three seeded runs of ~30 mixed operations, D7 positive control (the checker catches corruption).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, ok, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let T: Site;
const biller = (org: string) => ({ ...who.viewer(org), userId: "bill-1", permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"] });
const rows = async (sql: string, a: unknown[] = []) => (await w.db.system((c) => c.query(sql, a))).rows;
const rng = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
before(async () => { w = await createWorld(); S = await buildSite(w, { label: "gd" }); T = await buildSite(w, { label: "gd2" }); });
after(async () => { await w.close(); });

async function invoice(org: string, id: string, unitMinor: number, issue = true) {
  const b = biller(org); ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: id, patientRef: "pt1", extraLines: [{ code: "KD-EXAM", unitMinor }] }));
  if (issue) ok(await w.call(b, "POST", `/v1/invoices/${id}/issue`, {})); return id;
}

/** Every Gate D invariant for one organisation, recomputed from the ledger rows and compared with the API. Returns human-readable violations. */
async function gateD(org: string): Promise<string[]> {
  const v: string[] = []; const e = await rows("select * from ledger_entries where org_id=$1 order by id", [org]);
  const acct = new Map<string, number>(); const bump = (a: string, x: number) => acct.set(a, (acct.get(a) ?? 0) + x);
  for (const x of e) {
    const amt = Number(x.amount_minor);
    if (!Number.isSafeInteger(amt) || amt <= 0) v.push(`entry ${x.posting_key}: amount ${x.amount_minor}`);
    if (x.debit_account === x.credit_account) v.push(`entry ${x.posting_key}: one-sided`);
    bump(x.debit_account, amt); bump(x.credit_account, -amt);
    if (x.mirrors_key) {
      const o = e.find((y) => y.posting_key === x.mirrors_key);
      if (!o) v.push(`${x.posting_key} mirrors a missing entry ${x.mirrors_key}`);
      else if (x.kind === "INVOICE_VOID" && (o.debit_account !== x.credit_account || o.credit_account !== x.debit_account || Number(o.amount_minor) !== amt)) v.push(`${x.posting_key} is not the mirror of ${o.posting_key}`);
      else if (x.kind === "REFUND" && x.debit_account !== o.credit_account) v.push(`${x.posting_key} does not reverse the account of ${o.posting_key}`);
    }
  }
  const net = [...acct.values()].reduce((a, b) => a + b, 0); if (net !== 0) v.push(`organisation does not net to zero: ${net}`);
  for (const [a, bal] of acct) if (a.startsWith("CASH:") && bal < 0) v.push(`negative cash balance ${a} ${bal}`);
  const b = biller(org);
  for (const r of await rows("select id, status from invoices where org_id=$1", [org])) {
    const mine = e.filter((x) => x.source_type === "invoice" && x.source_id === r.id);
    const rec = mine.reduce((a, x) => a + (x.debit_account === "RECEIVABLE" ? Number(x.amount_minor) : 0) - (x.credit_account === "RECEIVABLE" ? Number(x.amount_minor) : 0), 0);
    const cash = mine.reduce((a, x) => a + (x.debit_account.startsWith("CASH:") ? Number(x.amount_minor) : 0) - (x.credit_account.startsWith("CASH:") ? Number(x.amount_minor) : 0), 0);
    const api = (await w.call(b, "GET", `/v1/invoices/${r.id}`)).body;
    const expected = r.status === "DRAFT" || r.status === "VOID" ? 0 : api.balanceMinor;
    if (rec !== expected) v.push(`${r.id}: receivable in the ledger ${rec} != API balance ${expected} (${r.status})`);
    if (cash !== api.paidMinor) v.push(`${r.id}: cash in the ledger ${cash} != API net paid ${api.paidMinor}`);
    if (rec < 0) v.push(`${r.id}: negative receivable ${rec}`);
    if (api.paidMinor < 0) v.push(`${r.id}: refunds exceed payments`);
  }
  return v;
}

test("D1: each organisation nets to zero, the API balance equals its entries, and no posting is shared across organisations", async () => {
  await invoice(S.orgId, "d1-a", 30000); await invoice(T.orgId, "d1-b", 45000);
  ok(await w.call(biller(S.orgId), "POST", "/v1/invoices/d1-a/payments", { amountMinor: 10000, method: "CARD" }));
  ok(await w.call(biller(T.orgId), "POST", "/v1/invoices/d1-b/payments", { amountMinor: 45000, method: "CASH" }));
  assert.deepEqual(await gateD(S.orgId), []); assert.deepEqual(await gateD(T.orgId), []);
  const shared = await rows("select posting_key from ledger_entries group by posting_key having count(distinct org_id) > 1"); assert.deepEqual(shared, []);
  const seen = await w.db.tenant(S.orgId, async (c) => (await c.query("select distinct org_id from ledger_entries")).rows.map((r) => r.org_id)); assert.deepEqual(seen, [S.orgId], "row level security: an organisation sees only its own entries");
});

test("D2: six identical payment requests at once post one entry; parallel voids post one mirror; two different payments of the whole balance post one", async () => {
  const b = biller(S.orgId); await invoice(S.orgId, "d2-a", 60000);
  const six = await Promise.all(Array.from({ length: 6 }, () => w.call(b, "POST", "/v1/invoices/d2-a/payments", { amountMinor: 20000, method: "CASH" }, { key: "d2-same-key" })));
  assert.ok(six.every((r) => r.status === 200 || r.status === 409), JSON.stringify(six.map((r) => r.status)));
  assert.equal((await rows("select count(*)::int n from ledger_entries where org_id=$1 and source_id='d2-a' and kind='PAYMENT'", [S.orgId]))[0].n, 1);
  await invoice(S.orgId, "d2-v", 12000);
  await Promise.all(Array.from({ length: 4 }, (_, k) => w.call(b, "POST", "/v1/invoices/d2-v/void", { reason: "duplicate" }, { key: `d2-void-key-${k}` })));
  assert.equal((await rows("select count(*)::int n from ledger_entries where org_id=$1 and source_id='d2-v' and kind='INVOICE_VOID'", [S.orgId]))[0].n, 1);
  await invoice(S.orgId, "d2-r", 40000);
  const race = await Promise.all([1, 2].map((k) => w.call(b, "POST", "/v1/invoices/d2-r/payments", { amountMinor: 40000, method: "CASH" }, { key: `d2-race-${k}` })));
  assert.equal(race.filter((r) => r.status === 200).length, 1);
  assert.equal((await rows("select count(*)::int n from ledger_entries where org_id=$1 and source_id='d2-r' and kind='PAYMENT'", [S.orgId]))[0].n, 1);
  assert.deepEqual(await gateD(S.orgId), []);
});

test("D3: a void mirrors its invoice and a full refund mirrors its payment (accounts swapped, equal amounts); a refund never exceeds the payment", async () => {
  const b = biller(S.orgId); await invoice(S.orgId, "d3-v", 25000);
  ok(await w.call(b, "POST", "/v1/invoices/d3-v/void", { reason: "entered twice" }));
  const [iv, vd] = await rows("select * from ledger_entries where org_id=$1 and source_id='d3-v' order by id", [S.orgId]);
  assert.deepEqual([vd.debit_account, vd.credit_account, Number(vd.amount_minor), vd.mirrors_key], [iv.credit_account, iv.debit_account, Number(iv.amount_minor), iv.posting_key]);
  await invoice(S.orgId, "d3-p", 18000); ok(await w.call(b, "POST", "/v1/invoices/d3-p/payments", { amountMinor: 18000, method: "CARD" }));
  assert.equal((await w.call(b, "POST", "/v1/invoices/d3-p/refunds", { amountMinor: 18001, method: "CARD" })).body.code, "REFUND_TOO_LARGE");
  ok(await w.call(b, "POST", "/v1/invoices/d3-p/refunds", { amountMinor: 18000, method: "CARD" }));
  const [, pay, rf] = await rows("select * from ledger_entries where org_id=$1 and source_id='d3-p' order by id", [S.orgId]);
  assert.deepEqual([rf.debit_account, rf.credit_account, Number(rf.amount_minor), rf.mirrors_key], [pay.credit_account, pay.debit_account, Number(pay.amount_minor), pay.posting_key]);
  assert.deepEqual(await gateD(S.orgId), []);
});

test("D4: exact decimal money: 100.00 paid as 33.33 + 33.33 + 33.34 nets the receivable to zero; a fractional amount is refused", async () => {
  const b = biller(S.orgId); await invoice(S.orgId, "d4", 10000);
  for (const [k, a] of [[1, 3333], [2, 3333], [3, 3334]] as const) ok(await w.call(b, "POST", "/v1/invoices/d4/payments", { amountMinor: a, method: "CASH" }, { key: `d4-split-${k}` }));
  const api = (await w.call(b, "GET", "/v1/invoices/d4")).body; assert.equal(api.balanceMinor, 0); assert.equal(api.paidMinor, 10000);
  assert.equal((await w.call(b, "POST", "/v1/invoices/d4/refunds", { amountMinor: 33.33, method: "CASH" })).status, 400);
  const types = await rows("select data_type from information_schema.columns where table_name='ledger_entries' and column_name='amount_minor'"); assert.equal(types[0].data_type, "bigint");
  assert.deepEqual(await gateD(S.orgId), []);
});

test("D5: ledger rows cannot be updated, deleted or truncated (database triggers)", async () => {
  await assert.rejects(w.db.system((c) => c.query("update ledger_entries set amount_minor = amount_minor + 1 where org_id=$1", [S.orgId])), /append-only/);
  await assert.rejects(w.db.system((c) => c.query("delete from ledger_entries where org_id=$1", [S.orgId])), /append-only/);
  await assert.rejects(w.db.system((c) => c.query("truncate ledger_entries")), /append-only/);
  await assert.rejects(w.db.system((c) => c.query("insert into ledger_entries(org_id,posting_key,kind,debit_account,credit_account,amount_minor,currency,source_type,source_id) values($1,'x','PAYMENT','CASH:CASH','RECEIVABLE',-5,'EGP','invoice','x')", [S.orgId])), "a negative amount is refused by the check constraint");
});

test("D6: three seeded runs of ~30 mixed operations (issue, payments, refunds, voids, replays, concurrent duplicates) keep every invariant after every step", async () => {
  for (const seed of [20261203, 3141592, 2718281]) {
    const site = await buildSite(w, { label: `gd6${seed % 97}` }); const org = site.orgId; const b = biller(org); const rand = rng(seed); const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push(await invoice(org, `s${i}`, 5000 + Math.floor(rand() * 40) * 250, i < 3));
    let accepted = 0;
    for (let n = 0; n < 30; n++) {
      const id = ids[Math.floor(rand() * ids.length)]!; const pick = rand(); const key = `seedkey-${seed}-${Math.floor(rand() * 18)}`;
      const view = (await w.call(b, "GET", `/v1/invoices/${id}`)).body; const room = Math.max(1, view.balanceMinor as number), paid = Math.max(1, view.paidMinor as number);
      let res;
      if (pick < 0.1) res = await w.call(b, "POST", `/v1/invoices/${id}/issue`, {}, { key });
      else if (pick < 0.45) res = await w.call(b, "POST", `/v1/invoices/${id}/payments`, { amountMinor: 1 + Math.floor(rand() * (room + 500)), method: rand() < 0.5 ? "CASH" : "CARD" }, { key });
      else if (pick < 0.65) { const amount = 1 + Math.floor(rand() * room); res = (await Promise.all([1, 2, 3].map(() => w.call(b, "POST", `/v1/invoices/${id}/payments`, { amountMinor: amount, method: "CASH" }, { key: `dup-${key}-${n}` }))))[0]!; }
      else if (pick < 0.9) res = await w.call(b, "POST", `/v1/invoices/${id}/refunds`, { amountMinor: 1 + Math.floor(rand() * (paid + 300)), method: "CASH" }, { key });
      else res = await w.call(b, "POST", `/v1/invoices/${id}/void`, { reason: "seeded" }, { key });
      assert.ok(res.status < 500, `seed ${seed} step ${n}: ${JSON.stringify(res.body)}`);
      if (res.status === 200) accepted++;
      assert.deepEqual(await gateD(org), [], `seed ${seed} after step ${n}`);
    }
    assert.ok(accepted >= 8, `seed ${seed}: only ${accepted} operations accepted`);
    const posted = (await rows("select count(*)::int n from ledger_entries where org_id=$1", [org]))[0].n; assert.ok(posted >= 5, `seed ${seed}: ${posted} postings`);
  }
});

test("D7 positive control: the checker catches a posting with no business fact behind it, and a broken mirror", async () => {
  const site = await buildSite(w, { label: "gdpc" }); const org = site.orgId; await invoice(org, "pc", 20000);
  assert.deepEqual(await gateD(org), []);
  await w.db.system((c) => c.query("insert into ledger_entries(org_id,posting_key,kind,debit_account,credit_account,amount_minor,currency,source_type,source_id) values($1,'ghost','PAYMENT','CASH:CASH','RECEIVABLE',5000,'EGP','invoice','pc')", [org]));
  const v = await gateD(org); assert.ok(v.some((x) => /receivable in the ledger 15000 != API balance 20000/.test(x)) && v.some((x) => /cash in the ledger 5000 != API net paid 0/.test(x)), JSON.stringify(v));
  await w.db.system((c) => c.query("insert into ledger_entries(org_id,posting_key,kind,debit_account,credit_account,amount_minor,currency,source_type,source_id,mirrors_key) values($1,'bad-void','INVOICE_VOID','REVENUE','RECEIVABLE',1,'EGP','invoice','pc','invoice:pc:issued')", [org]));
  assert.ok((await gateD(org)).some((x) => /is not the mirror/.test(x)));
});
