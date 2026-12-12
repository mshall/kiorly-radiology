import test from "node:test";
import assert from "node:assert/strict";
import { proposeFromRegister, type RegisterReader } from "../src/reading-eligibility.ts";

const cred = (staffRef: string, kind: string, o: Record<string, unknown> = {}) => ({ credentialId: `${staffRef}-${kind}`, orgRef: "org", staffRef, kind, issuer: "Syndicate", number: "1", status: "VERIFIED", issuedOn: "2020-01-01", expiresOn: "2030-01-01", ...o }) as never;
const full = (id: string, o: Partial<RegisterReader> = {}): RegisterReader => ({ staffRef: id, modalities: ["CT", "MRI"], credentials: [cred(id, "PROFESSIONAL_LICENCE"), cred(id, "SYNDICATE_REGISTRATION")], openReads: 0, onDuty: [{ fromMin: 480, toMin: 960 }], maxWeeklyMinutes: 2400, ...o });
const exam = { examId: "e1", orgRef: "org", modality: "CT" as const, day: "2027-01-11", startMin: 600, endMin: 630 };

test("proposes the eligible reader with the lightest queue, as a proposal only", () => {
  const p = proposeFromRegister(exam, [full("a", { openReads: 9 }), full("b", { openReads: 2 })]);
  assert.equal(p.proposedReaderId, "b"); assert.equal(p.requiresAcceptance, true); assert.equal(p.escalate, false);
});
test("a lapsed or missing signing credential excludes the reader whatever their queue", () => {
  const lapsed = full("lapsed", { credentials: [cred("lapsed", "PROFESSIONAL_LICENCE", { expiresOn: "2026-12-31" }), cred("lapsed", "SYNDICATE_REGISTRATION")] });
  const noSyndicate = full("nosyn", { credentials: [cred("nosyn", "PROFESSIONAL_LICENCE")] });
  const unverified = full("unver", { credentials: [cred("unver", "PROFESSIONAL_LICENCE", { status: "PENDING" }), cred("unver", "SYNDICATE_REGISTRATION")] });
  const p = proposeFromRegister(exam, [lapsed, noSyndicate, unverified, full("ok", { openReads: 50 })]);
  assert.equal(p.proposedReaderId, "ok");
  assert.deepEqual(p.excluded.map((e) => e.readerId).sort(), ["lapsed", "nosyn", "unver"]);
});
test("modality qualification, leave, hours and weekly cap are hard constraints", () => {
  const p = proposeFromRegister(exam, [full("us", { modalities: ["US"] }), full("leave", { onLeave: true }), full("off", { onDuty: [] }), full("capped", { maxWeeklyMinutes: 100, assignedMinutesThisWeek: 90 })]);
  assert.equal(p.proposedReaderId, null); assert.equal(p.escalate, true); assert.equal(p.excluded.length, 4);
});
test("a tie on queue length is broken by id, so the answer is stable", () => {
  assert.equal(proposeFromRegister(exam, [full("z"), full("m")]).proposedReaderId, "m");
});
