// R12 screening programme: open recalls (category 0) and short-interval follow-ups (3) with due dates and overdue flags, closed ones with outcomes; a
// printable recall letter in Arabic or English without category or finding; only open follow-ups get a letter; switched off = refused.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "scr" }); w.clock.t = Date.parse("2027-03-01T08:00:00.000Z");
  const ins = (id: string, cat: string, due: string, status = "OPEN") => w.db.system((c) => c.query("insert into report_followups(org_id,id,report_id,exam_id,patient_key,scheme,category,action,due_on,status,rule_approved_by) values($1,$2,$3,$4,$5,'BIRADS',$6,$7,$8,$9,'rad-1')", [S.orgId, id, `r-${id}`, `e-${id}`, S.patientKey, cat, cat === "0" ? "ADDITIONAL_IMAGING" : "SHORT_INTERVAL_FOLLOW_UP", due, status]));
  await ins("f0", "0", "2027-02-01"); await ins("f3", "3", "2027-08-01"); await ins("fd", "3", "2026-12-01", "DONE");
});
after(async () => { await w?.close(); });

test("programme view: open recalls and short-interval follow-ups with overdue flags; closed ones with their outcome", async () => {
  const r = await w.app.screeningProgramme(who.reception(S.orgId), {});
  assert.deepEqual(r.open.map((x: any) => x.followupId).sort(), ["f0", "f3"]); assert.equal(r.overdue, 1); assert.equal(r.open.find((x: any) => x.followupId === "f0")!.overdue, true);
  assert.equal(r.closed[0]!.status, "DONE"); assert.equal(r.recallRate, null, "no coded assessments in the period: no rate invented");
  await rejectsCode(w.app.screeningProgramme(who.reception(S.orgId), { scheme: "XYZ" }), "INVALID_INPUT");
});

test("recall letter: Arabic and English, due date and centre, no category or finding; only for open follow-ups; off = refused", async () => {
  const en = (await w.app.recallLetter(who.reception(S.orgId), "f0", "en")).body.toString();
  assert.match(en, /further imaging/); assert.match(en, /2027-02-01/); assert.ok(!/BIRADS|category|ADDITIONAL_IMAGING/i.test(en), "no category or finding on the letter");
  const ar = (await w.app.recallLetter(who.reception(S.orgId), "f3", "ar")).body.toString(); assert.match(ar, /dir="rtl"/); assert.match(ar, /تصوير إضافي/);
  await rejectsCode(w.app.recallLetter(who.reception(S.orgId), "fd", "en"), "INVALID_TRANSITION");
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" }, disabled: ["radiology.screening_programme"] }, "off");
  await rejectsCode(w.app.recallLetter(who.reception(S.orgId), "f0", "en"), "FEATURE_DISABLED");
});
