// E48 Audit and Compliance on the shared engine (@kiorly/engines auditChain): seal, verify, tamper detection, refusal to seal a broken chain, scheduled tick, permission, isolation.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who, fullFlow } from "./helpers.ts";
import type { World } from "./helpers.ts";
import { auditEntryHash } from "../src/db.ts";

let w: World; let n = 0;
const officer = (org: string) => ({ ...who.admin(org), userId: "officer-1", permissions: ["radiology.audit.verify", "radiology.view"] });
before(async () => { w = await createWorld(() => ({ auditSealMarginMs: 0 })); });
after(async () => { await w.close(); });
/** A fresh organisation with a full clinical flow behind it (tens of audit entries). */
async function fresh(): Promise<string> { const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: `aud${n++}` }); await fullFlow(w, s, { hh: "09" }); return s.orgId; }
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

test("an untouched chain verifies; a seal covers every row so far; with nothing new there is nothing to seal; the next seal chains to the previous one", async () => {
  const org = await fresh(); const o = officer(org); await sleep(5);
  const v0 = await w.app.auditChainVerify(o); assert.equal(v0.ok, true); assert.equal(v0.checkpoints, 0); assert.ok(v0.unsealedRows > 10);
  const s1 = await w.app.auditChainSeal(o); assert.equal(s1.sealed, true); assert.equal(s1.sealed && s1.rows, v0.unsealedRows);
  const again = await w.app.auditChainSeal(o); assert.deepEqual([again.sealed, again.sealed ? null : again.reason], [false, "NOTHING_TO_SEAL"]);
  await w.app.setConfig(who.admin(org), "release_policy", { releaseRequiresPayment: false, peerReviewRequired: false }, "new audit entry"); await sleep(5);
  const s2 = await w.app.auditChainSeal(o); assert.equal(s2.sealed, true); assert.equal(s2.sealed && s2.seq, 2);
  const v = await w.app.auditChainVerify(o); assert.deepEqual([v.ok, v.checkpoints, v.unsealedRows], [true, 2, 0]);
});

test("the margin: rows younger than the margin are not sealed (a transaction still in flight can never land inside a sealed range)", async () => {
  const { auditChainApi } = await import("../src/audit-chain.ts"); const org = await fresh(); const slow = auditChainApi(w.db, { sealMarginMs: 60_000 });
  const r = await slow.auditChainSeal(officer(org)); assert.deepEqual([r.sealed, r.sealed ? null : r.reason], [false, "NOTHING_TO_SEAL"]);
});

test("an edited sealed row is found (hash mismatch); restoring it clears the finding", async () => {
  const org = await fresh(); const o = officer(org); await sleep(5); await w.app.auditChainSeal(o); const r = (await rows(org))[3]!;
  await tamper("update audit_log set detail = '{\"forged\":true}' where id=$1", [r.id]);
  const v = await w.app.auditChainVerify(o); assert.equal(v.ok, false); assert.deepEqual(v.failures, [{ seq: 1, reason: "HASH_MISMATCH" }]);
  await tamper("update audit_log set detail = $2 where id=$1", [r.id, JSON.stringify(r.detail)]); assert.equal((await w.app.auditChainVerify(o)).ok, true);
});

test("a consistent rewrite (edit plus re-hash of the per-row chain) is caught by the seal even though the per-row chain still links", async () => {
  const org = await fresh(); const o = officer(org); await sleep(5); await w.app.auditChainSeal(o); const k = (await rows(org))[2]!;
  await tamper("update audit_log set actor = 'someone-else' where id=$1", [k.id]); await rehashFrom(org, Number(k.id));
  const v = await w.app.auditChainVerify(o); assert.equal(v.rowChainOk, true, "the attacker re-hashed the per-row chain"); assert.equal(v.ok, false); assert.equal(v.failures[0]!.reason, "HASH_MISMATCH");
});

test("deleting a sealed row is found; a broken chain is never sealed; an edit after the last seal is found by the per-row chain", async () => {
  const org = await fresh(); const o = officer(org); await sleep(5); await w.app.auditChainSeal(o); const all = await rows(org);
  await tamper("delete from audit_log where id=$1", [all[4]!.id]);
  const v = await w.app.auditChainVerify(o); assert.equal(v.ok, false); assert.equal(v.failures[0]!.reason, "ROW_COUNT_MISMATCH"); assert.equal(v.rowChainOk, false);
  await w.app.setConfig(who.admin(org), "release_policy", { releaseRequiresPayment: false, peerReviewRequired: true }, "after the tamper"); await sleep(5);
  await rejectsCode(w.app.auditChainSeal(o), "AUDIT_CHAIN_BROKEN");
  const org2 = await fresh(); await sleep(5); const last = (await rows(org2)).at(-1)!; await tamper("update audit_log set action = 'FORGED' where id=$1", [last.id]);
  const v2 = await w.app.auditChainVerify(officer(org2)); assert.deepEqual([v2.ok, v2.rowChainOk, v2.failures.length], [false, false, 0], "unsealed rows are protected by the per-row chain only until they are sealed");
});

test("the scheduled tick seals healthy organisations and reports (never seals) a broken one", async () => {
  const bad = await fresh(); const good = await fresh(); await sleep(5); await tamper("update audit_log set detail = '{\"x\":1}' where id=$1", [(await rows(bad))[1]!.id]);
  const r = await w.app.auditSealTick(); assert.ok(r.broken.includes(bad)); assert.equal(r.broken.includes(good), false);
  const v = await w.app.auditChainVerify(officer(good)); assert.deepEqual([v.ok, v.unsealedRows], [true, 0]);
});

test("permission and isolation: no permission, no verification; the seal table is append-only and per tenant", async () => {
  const org = await fresh(); await rejectsCode(w.app.auditChainVerify(who.admin(org)), "FORBIDDEN"); await rejectsCode(w.app.auditChainSeal(who.reception(org)), "FORBIDDEN");
  await sleep(5); await w.app.auditChainSeal(officer(org)); const other = await fresh();
  await assert.rejects(w.db.system((c) => c.query("update audit_chain_seals set row_count = 1")), /append-only/); await assert.rejects(w.db.system((c) => c.query("delete from audit_chain_seals")), /append-only/);
  assert.deepEqual(await w.db.tenant(other, async (c) => (await c.query("select * from audit_chain_seals")).rows), []);
});
