// E48 Audit and Compliance: chain verification, checkpoints, tamper detection (edit, consistent rewrite, deletion), refusal to seal a broken chain, scheduled seal, isolation.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who, fullFlow } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { auditEntryHash } from "../src/db.ts";

let w: World; let S: Site; let T: Site;
const officer = (org: string) => ({ ...who.admin(org), userId: "officer-1", permissions: ["radiology.audit.verify", "radiology.view"] });
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "aud" }); T = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "audt" }); await fullFlow(w, S, { hh: "09" }); await fullFlow(w, T, { hh: "09" }); });
after(async () => { await w.close(); });

/** Owner-level tampering: the append-only trigger is disabled for the statement, as a privileged attacker or a careless migration could. */
const tamper = (sql: string, args: unknown[] = []) => w.db.system(async (c) => { await c.query("alter table audit_log disable trigger audit_no_update"); await c.query(sql, args); await c.query("alter table audit_log enable trigger audit_no_update"); });
const rows = async (org: string) => (await w.db.system((c) => c.query("select * from audit_log where org_id=$1 order by id", [org]))).rows;
/** What a careful attacker does after editing entry k: re-hash every later entry so the chain is internally consistent again. */
async function rehashFrom(org: string, id: number) {
  await w.db.system(async (c) => {
    await c.query("alter table audit_log disable trigger audit_no_update");
    let prev = "GENESIS";
    for (const r of (await c.query("select * from audit_log where org_id=$1 order by id", [org])).rows) { const h = auditEntryHash(prev, org, r); if (Number(r.id) >= id) await c.query("update audit_log set prev_hash=$2, hash=$3 where id=$1", [r.id, prev, h]); prev = Number(r.id) >= id ? h : r.hash; }
    await c.query("alter table audit_log enable trigger audit_no_update");
  });
}

test("an untouched chain verifies; sealing anchors it; sealing again with nothing new is a no-op; new entries need a new seal", async () => {
  const o = officer(S.orgId);
  const v0 = await w.app.auditChainVerify(o); assert.equal(v0.ok, true); assert.ok(v0.entries > 10); assert.equal(v0.checkpoints, 0); assert.equal(v0.unsealedEntries, v0.entries);
  const s1 = await w.app.auditChainSeal(o); assert.equal(s1.sealed, true); assert.equal(s1.entryCount, v0.entries);
  const again = await w.app.auditChainSeal(o); assert.equal(again.sealed, false); assert.equal(again.checkpointId, s1.checkpointId);
  await w.app.setConfig(who.admin(S.orgId), "release_policy", { releaseRequiresPayment: false, peerReviewRequired: false }, "new audit entry");
  const v1 = await w.app.auditChainVerify(o); assert.equal(v1.ok, true); assert.equal(v1.checkpoints, 1); assert.ok(v1.unsealedEntries >= 1);
  const s2 = await w.app.auditChainSeal(o); assert.equal(s2.sealed, true); assert.ok(s2.uptoId! > s1.uptoId!);
});

test("an edited entry is found (hash mismatch)", async () => {
  const o = officer(T.orgId); const r = (await rows(T.orgId))[3]!;
  await tamper("update audit_log set detail = '{\"forged\":true}' where id=$1", [r.id]);
  const v = await w.app.auditChainVerify(o); assert.equal(v.ok, false); assert.equal(v.problems[0]!.code, "HASH_MISMATCH"); assert.equal(v.problems[0]!.atId, Number(r.id));
  await tamper("update audit_log set detail = $2 where id=$1", [r.id, JSON.stringify(r.detail)]);
  assert.equal((await w.app.auditChainVerify(o)).ok, true);
});

test("a consistent rewrite (edit plus re-hash of everything after) passes the plain chain but is caught by the checkpoint", async () => {
  const o = officer(T.orgId); await w.app.auditChainSeal(o); const all = await rows(T.orgId); const k = all[2]!;
  await tamper("update audit_log set actor = 'someone-else' where id=$1", [k.id]); await rehashFrom(T.orgId, Number(k.id));
  const v = await w.app.auditChainVerify(o);
  assert.equal(v.problems.some((p) => p.code === "HASH_MISMATCH" || p.code === "LINK_BROKEN"), false, "the rewritten chain is internally consistent");
  assert.ok(v.problems.some((p) => p.code === "CHECKPOINT_HASH_CHANGED"), JSON.stringify(v.problems)); assert.equal(v.ok, false);
});

test("deleting a sealed entry is found, and a broken chain is never sealed", async () => {
  const o = officer(S.orgId); const all = await rows(S.orgId); const victim = all[4]!;
  await tamper("delete from audit_log where id=$1", [victim.id]);
  const v = await w.app.auditChainVerify(o); assert.equal(v.ok, false); assert.ok(v.problems.some((p) => p.code === "LINK_BROKEN"));
  await w.app.setConfig(who.admin(S.orgId), "release_policy", { releaseRequiresPayment: false, peerReviewRequired: true }, "after the tamper");
  await rejectsCode(w.app.auditChainSeal(o), "AUDIT_CHAIN_BROKEN");
  const last = (await rows(S.orgId)).at(-1)!; assert.ok(last);
});

test("the scheduled tick seals every healthy organisation and reports (never seals) a broken one", async () => {
  const U = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "audu" });
  const r = await w.app.auditSealTick();
  assert.ok(r.broken.includes(S.orgId) && r.broken.includes(T.orgId), JSON.stringify(r));
  assert.equal(r.broken.includes(U.orgId), false);
  const v = await w.app.auditChainVerify(officer(U.orgId)); assert.equal(v.ok, true); assert.equal(v.unsealedEntries, 0);
});

test("permission and isolation: no permission, no verification; the checkpoint table is append-only and per tenant", async () => {
  await rejectsCode(w.app.auditChainVerify(who.admin(S.orgId)), "FORBIDDEN"); await rejectsCode(w.app.auditChainSeal(who.reception(S.orgId)), "FORBIDDEN");
  await assert.rejects(w.db.system((c) => c.query("update audit_chain_checkpoints set entry_count = 1")), /append-only/);
  await assert.rejects(w.db.system((c) => c.query("delete from audit_chain_checkpoints")), /append-only/);
  const seenByU = await w.db.tenant(T.orgId, async (c) => (await c.query("select distinct org_id from audit_chain_checkpoints")).rows.map((x) => x.org_id));
  assert.deepEqual(seenByU, [T.orgId]);
});
