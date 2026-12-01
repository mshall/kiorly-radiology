// E48 Audit and Compliance: chain verification, checkpoints, tamper detection (edit, consistent rewrite, deletion), refusal to seal a broken chain, scheduled seal, isolation.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, ok, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { auditEntryHash } from "../src/db.ts";

let w: World; let S: Site; let T: Site;
const officer = (org: string) => ({ ...who.viewer(org), userId: "officer-1", permissions: ["dental.view", "dental.audit.verify"] });
async function activity(s: Site) { const dr = who.dentist(s.orgId); ok(await w.call(dr, "POST", "/v1/exams", { examId: `e-${s.orgId}`, patientRef: s.patient, dentition: "PERMANENT" })); ok(await w.call(dr, "PUT", `/v1/exams/e-${s.orgId}/teeth/16`, { findings: [{ condition: "CARIES", surfaces: ["O"] }] })); ok(await w.call(dr, "POST", `/v1/exams/e-${s.orgId}/sign`, {})); }
before(async () => { w = await createWorld(); S = await buildSite(w, { label: "daud" }); T = await buildSite(w, { label: "daudt" }); await activity(S); await activity(T); });
after(async () => { await w.close(); });

const tamper = (sql: string, args: unknown[] = []) => w.db.system(async (c) => { await c.query("alter table audit_log disable trigger audit_no_update"); await c.query(sql, args); await c.query("alter table audit_log enable trigger audit_no_update"); });
const rows = async (org: string) => (await w.db.system((c) => c.query("select * from audit_log where org_id=$1 order by id", [org]))).rows;
async function rehashFrom(org: string, id: number) {
  await w.db.system(async (c) => {
    await c.query("alter table audit_log disable trigger audit_no_update");
    let prev = "GENESIS";
    for (const r of (await c.query("select * from audit_log where org_id=$1 order by id", [org])).rows) { const h = auditEntryHash(prev, org, r); if (Number(r.id) >= id) await c.query("update audit_log set prev_hash=$2, hash=$3 where id=$1", [r.id, prev, h]); prev = Number(r.id) >= id ? h : r.hash; }
    await c.query("alter table audit_log enable trigger audit_no_update");
  });
}
const verify = async (org: string) => ok(await w.call(officer(org), "GET", "/v1/audit/chain"));

test("an untouched chain verifies; sealing anchors it; the seal request is itself audited, so a second seal anchors that entry", async () => {
  const o = officer(S.orgId); const v0 = await verify(S.orgId); assert.equal(v0.ok, true); assert.ok(v0.entries > 8); assert.equal(v0.checkpoints, 0);
  const s1 = ok(await w.call(o, "POST", "/v1/audit/chain/seal", {})); assert.equal(s1.sealed, true); assert.equal(s1.entryCount, v0.entries + 0);
  const again = ok(await w.call(o, "POST", "/v1/audit/chain/seal", {})); assert.equal(again.sealed, true, "the seal request itself is audited, so there is one more entry to anchor"); assert.ok(again.uptoId > s1.uptoId);
  const v1 = await verify(S.orgId); assert.equal(v1.ok, true); assert.equal(v1.checkpoints, 2);
});

test("an edited entry is found (hash mismatch)", async () => {
  const r = (await rows(T.orgId))[3]!;
  await tamper("update audit_log set detail = '{\"forged\":true}' where id=$1", [r.id]);
  const v = await verify(T.orgId); assert.equal(v.ok, false); assert.equal(v.problems[0].code, "HASH_MISMATCH"); assert.equal(v.problems[0].atId, Number(r.id));
  await tamper("update audit_log set detail = $2 where id=$1", [r.id, JSON.stringify(r.detail)]);
  assert.equal((await verify(T.orgId)).ok, true);
});

test("a consistent rewrite (edit plus re-hash of everything after) passes the plain chain but is caught by the checkpoint", async () => {
  ok(await w.call(officer(T.orgId), "POST", "/v1/audit/chain/seal", {})); const k = (await rows(T.orgId))[2]!;
  await tamper("update audit_log set actor = 'someone-else' where id=$1", [k.id]); await rehashFrom(T.orgId, Number(k.id));
  const v = await verify(T.orgId);
  assert.equal(v.problems.some((p: any) => p.code === "HASH_MISMATCH" || p.code === "LINK_BROKEN"), false);
  assert.ok(v.problems.some((p: any) => p.code === "CHECKPOINT_HASH_CHANGED"), JSON.stringify(v.problems)); assert.equal(v.ok, false);
});

test("deleting a sealed entry is found, and a broken chain is never sealed", async () => {
  const victim = (await rows(S.orgId))[4]!; await tamper("delete from audit_log where id=$1", [victim.id]);
  const v = await verify(S.orgId); assert.equal(v.ok, false); assert.ok(v.problems.some((p: any) => p.code === "LINK_BROKEN"));
  const r = await w.call(officer(S.orgId), "POST", "/v1/audit/chain/seal", {}); assert.equal(r.status, 409); assert.equal(r.body.code, "AUDIT_CHAIN_BROKEN");
});

test("the scheduled tick seals every healthy organisation and reports (never seals) a broken one", async () => {
  const U = await buildSite(w, { label: "daudu" });
  const r = await w.app.auditSealTick();
  assert.ok(r.broken.includes(S.orgId) && r.broken.includes(T.orgId), JSON.stringify(r)); assert.equal(r.broken.includes(U.orgId), false);
  const v = await verify(U.orgId); assert.equal(v.ok, true); assert.equal(v.unsealedEntries, 0);
});

test("permission and isolation: no permission, no verification; the checkpoint table is append-only and per tenant", async () => {
  assert.equal((await w.call(who.admin(S.orgId), "GET", "/v1/audit/chain")).status, 403); assert.equal((await w.call(who.dentist(S.orgId), "POST", "/v1/audit/chain/seal", {})).status, 403);
  await assert.rejects(w.db.system((c) => c.query("update audit_chain_checkpoints set entry_count = 1")), /append-only/);
  await assert.rejects(w.db.system((c) => c.query("delete from audit_chain_checkpoints")), /append-only/);
  assert.deepEqual(await w.db.tenant(T.orgId, async (c) => (await c.query("select distinct org_id from audit_chain_checkpoints")).rows.map((x) => x.org_id)), [T.orgId]);
});
