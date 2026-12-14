// V6 Wave 3: reading-assignment proposal route (flag radiology.reading_assignment, OFF by default).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { FLAG_READING_ASSIGNMENT } from "../src/reading-queue.ts";
import { buildSite, createWorld, fullFlow, rejectsCode, who, type World } from "./helpers.ts";

let w: World;

before(async () => { w = await createWorld(); });
after(async () => { await w?.close(); });

test("reading-assignment proposal is FEATURE_DISABLED until the flag is on", async () => {
  const S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "read-assign" });
  await w.db.system((c) => c.query("insert into staff_links(org_id,id,role,display_name,status,invited_by) values($1,'rad-1','RADIOLOGIST','Rad 1','ACTIVE','admin-1') on conflict do nothing", [S.orgId]));
  const rep = who.radiologist(S.orgId);
  const f = await fullFlow(w, S, { until: "acquired" });
  await rejectsCode(w.app.readingAssignmentProposal(rep, f.examId), "FEATURE_DISABLED");
  await w.app.setConfig(who.kiorly(S.orgId), "flags", {
    enabled: ["radiology.enabled", "radiology.marketplace", FLAG_READING_ASSIGNMENT],
    gateEvidence: { "radiology.enabled": "G", "radiology.marketplace": "G", [FLAG_READING_ASSIGNMENT]: "G-test" },
  }, "reading assignment on");
  const p = await w.app.readingAssignmentProposal(rep, f.examId);
  assert.equal(p.requiresAcceptance, true);
  assert.ok("proposedReaderId" in p);
});