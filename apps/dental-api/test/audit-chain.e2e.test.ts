// E48 Audit and Compliance (Dental) on the shared engine (@kiorex/engines auditChain): seal, verify, tamper detection, refusal to seal a broken chain, scheduled tick, permission, isolation.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, ok, who } from "./helpers.ts";
import type { World } from "./helpers.ts";
import { auditEntryHash } from "../src/db.ts";
import { sealChain } from "../src/audit-chain.ts";

let w: World; let n = 0;
const officer = (org: string) => ({ ...who.viewer(org), userId: "officer-1", permissions: ["dental.view", "dental.audit.verify"] });
const verify = async (org: string) => ok(await w.call(officer(org), "GET", "/v1/audit/chain")); const seal = (org: string) => w.call(officer(org), "POST", "/v1/audit/chain/seal", {});
before(async () => { w = await createWorld(); });
after(async () => { await w.close(); });
async function fresh(): Promise<string> {
  const s = await buildSite(w, { label: `daud${n++}` }); const dr = who.dentist(s.orgId);
  ok(await w.call(dr, "POST", "/v1/exams", { examId: `e-${s.orgId}`, patientRef: s.patient, dentition: "PERMANENT" })); ok(await w.call(dr, "PUT", `/v1/exams/e-${s.orgId}/teeth/16`, { findings: [{ condition: "CARIES", surfaces: ["O"] }] })); ok(await w.call(dr, "POST", `/v1/exams/e-${s.orgId}/sign`, {}));
  await sleep(5); return s.orgId;
}
const tamper = (sql: string, args: unknown[] = []) => w.db.system(async (c) => { await c.query("alter table audit_log disable trigger audit_no_update"); await c.query(sql, args); await c.query("alter table audit_log enable trigger audit_no_update"); });
const rows = async (org: string) => (await w.db.system((c) => c.query("select * from audit_log where org_id=$1 order by id", [org]))).rows;
async function rehashFrom(org: string, id: number) {
  await w.db.system(async (c) => {
    await c.query("alter table audit_log disable trigger audit_no_update"); let prev = "GENESIS";
    for (const r of (await c.query("select * from audit_log where org_id=$1 order by id", [org])).rows) { const h = auditEntryHash(prev, org, r); if (Number(r.id) >= id) await c.query("update audit_log set prev_hash=$2, hash=$3 where id=$1", [r.id, prev, h]); prev = Number(r.id) >= id ? h : r.hash; }
    await c.query("alter table audit_log enable trigger audit_no_update");
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("an untouched chain verifies; a seal covers every row so far; the seal request is itself audited, so the next seal chains to the previous one", async () => {
  const org = await fresh(); const v0 = await verify(org); assert.equal(v0.ok, true); assert.equal(v0.checkpoints, 0); assert.ok(v0.unsealedRows > 8);
  const s1 = ok(await seal(org)); assert.equal(s1.sealed, true); assert.equal(s1.rows, v0.unsealedRows); await sleep(5);
  const s2 = ok(await seal(org)); assert.deepEqual([s2.sealed, s2.seq, s2.rows], [true, 2, 1], "the one new row is the first seal request"); await sleep(5);
  const v = await verify(org); assert.deepEqual([v.ok, v.checkpoints], [true, 2]);
});

test("the margin: rows younger than the margin are not sealed", async () => {
  const org = await fresh(); const r = await w.db.system((c) => sealChain(c, org, "t", 60_000)); assert.deepEqual([r.sealed, r.sealed ? null : r.reason], [false, "NOTHING_TO_SEAL"]); assert.equal((await verify(org)).checkpoints, 0);
});

test("an edited sealed row is found (hash mismatch); restoring it clears the finding", async () => {
  const org = await fresh(); ok(await seal(org)); const r = (await rows(org))[3]!;
  await tamper("update audit_log set detail = '{\"forged\":true}' where id=$1", [r.id]);
  const v = await verify(org); assert.equal(v.ok, false); assert.deepEqual(v.failures, [{ seq: 1, reason: "HASH_MISMATCH" }]);
  await tamper("update audit_log set detail = $2 where id=$1", [r.id, JSON.stringify(r.detail)]); assert.equal((await verify(org)).ok, true);
});

test("a consistent rewrite (edit plus re-hash of the per-row chain) is caught by the seal even though the per-row chain still links", async () => {
  const org = await fresh(); ok(await seal(org)); const k = (await rows(org))[2]!;
  await tamper("update audit_log set actor = 'someone-else' where id=$1", [k.id]); await rehashFrom(org, Number(k.id));
  const v = await verify(org); assert.equal(v.rowChainOk, true); assert.equal(v.ok, false); assert.equal(v.failures[0].reason, "HASH_MISMATCH");
});

test("deleting a sealed row is found; a broken chain is never sealed; an edit after the last seal is found by the per-row chain", async () => {
  const org = await fresh(); ok(await seal(org)); await tamper("delete from audit_log where id=$1", [(await rows(org))[4]!.id]);
  const v = await verify(org); assert.equal(v.ok, false); assert.equal(v.failures[0].reason, "ROW_COUNT_MISMATCH"); assert.equal(v.rowChainOk, false);
  const r = await seal(org); assert.equal(r.status, 409); assert.equal(r.body.code, "AUDIT_CHAIN_BROKEN");
  const org2 = await fresh(); await tamper("update audit_log set action = 'FORGED' where id=$1", [(await rows(org2)).at(-1)!.id]);
  const v2 = await verify(org2); assert.deepEqual([v2.ok, v2.rowChainOk, v2.failures.length], [false, false, 0]);
});

test("the scheduled tick seals healthy organisations and reports (never seals) a broken one", async () => {
  const bad = await fresh(); const good = await fresh(); await tamper("update audit_log set detail = '{\"x\":1}' where id=$1", [(await rows(bad))[1]!.id]);
  const r = await w.app.auditSealTick(); assert.ok(r.broken.includes(bad)); assert.equal(r.broken.includes(good), false);
  const v = await verify(good); assert.deepEqual([v.ok, v.unsealedRows <= 1], [true, true]);
});

test("permission and isolation: no permission, no verification; the seal table is append-only and per tenant", async () => {
  const org = await fresh(); assert.equal((await w.call(who.admin(org), "GET", "/v1/audit/chain")).status, 403); assert.equal((await w.call(who.dentist(org), "POST", "/v1/audit/chain/seal", {})).status, 403);
  ok(await seal(org)); const other = await fresh();
  await assert.rejects(w.db.system((c) => c.query("update audit_chain_seals set row_count = 1")), /append-only/); await assert.rejects(w.db.system((c) => c.query("delete from audit_chain_seals")), /append-only/);
  assert.deepEqual(await w.db.tenant(other, async (c) => (await c.query("select * from audit_chain_seals")).rows), []);
});
