// V6 Wave 3: reading-assignment proposal route (flag radiology.reading_assignment, default ON).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { FLAG_READING_ASSIGNMENT } from "../src/reading-queue.ts";
import { buildSite, createWorld, fullFlow, rejectsCode, who, type World } from "./helpers.ts";

let w: World;

before(async () => { w = await createWorld(); });
after(async () => { await w?.close(); });

test("reading-assignment proposal is on by default and can be switched off", async () => {
  const S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "read-assign" });
  await w.db.system((c) => c.query("insert into staff_links(org_id,id,role,display_name,status,invited_by) values($1,'rad-1','RADIOLOGIST','Rad 1','ACTIVE','admin-1') on conflict do nothing", [S.orgId]));
  const rep = who.radiologist(S.orgId);
  const f = await fullFlow(w, S, { until: "acquired" });
  const p = await w.app.readingAssignmentProposal(rep, f.examId);
  assert.equal(p.requiresAcceptance, true);
  assert.ok("proposedReaderId" in p);

  await w.app.setConfig(who.kiorly(S.orgId), "flags", {
    enabled: ["radiology.enabled", "radiology.marketplace"],
    gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" },
    disabled: [FLAG_READING_ASSIGNMENT],
  }, "reading assignment off");
  await rejectsCode(w.app.readingAssignmentProposal(rep, f.examId), "FEATURE_DISABLED");

  await w.app.setConfig(who.kiorly(S.orgId), "flags", {
    enabled: ["radiology.enabled", "radiology.marketplace", FLAG_READING_ASSIGNMENT],
    gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2", [FLAG_READING_ASSIGNMENT]: "G-test" },
    disabled: [],
  }, "reading assignment on");
  const p2 = await w.app.readingAssignmentProposal(rep, f.examId);
  assert.equal(p2.requiresAcceptance, true);
  assert.ok("proposedReaderId" in p2);
});