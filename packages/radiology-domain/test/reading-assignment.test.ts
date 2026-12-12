import test from "node:test";
import assert from "node:assert/strict";
import { proposeReaders, type Reader } from "../src/index.ts";

const r = (readerId: string, o: Partial<Reader> = {}): Reader => ({ readerId, canSign: true, modalities: ["CT", "MRI"], specialties: ["NEURO"], available: true, openReads: 0, ...o });
const exam = { examId: "e1", modality: "CT" as const, priority: "ROUTINE" as const };

test("proposes the eligible reader with the lightest queue, and only as a proposal", () => {
  const p = proposeReaders(exam, [r("a", { openReads: 9 }), r("b", { openReads: 2 }), r("c", { openReads: 5 })]);
  assert.equal(p.proposedReaderId, "b"); assert.equal(p.requiresAcceptance, true);
  assert.deepEqual(p.eligible.map((x) => x.readerId), ["b", "c", "a"]);
});
test("an unqualified reader is never proposed, however empty their queue is", () => {
  const p = proposeReaders(exam, [r("us-only", { modalities: ["US"], openReads: 0 }), r("ct", { openReads: 40 })]);
  assert.equal(p.proposedReaderId, "ct");
  assert.deepEqual(p.excluded, [{ readerId: "us-only", reason: "NOT_QUALIFIED_FOR_MODALITY" }]);
});
test("a reader whose signing right lapsed or was never verified is excluded first", () => {
  const p = proposeReaders(exam, [r("lapsed", { canSign: false, modalities: [] })]);
  assert.deepEqual(p.excluded, [{ readerId: "lapsed", reason: "CANNOT_SIGN" }]);
  assert.equal(p.proposedReaderId, null);
});
test("a required specialty and availability are hard constraints", () => {
  const p = proposeReaders({ ...exam, requiredSpecialty: "MSK" }, [r("neuro"), r("msk-away", { specialties: ["MSK"], available: false }), r("msk", { specialties: ["MSK"], openReads: 7 })]);
  assert.equal(p.proposedReaderId, "msk");
  assert.deepEqual(p.excluded.map((x) => x.reason), ["MISSING_SPECIALTY", "UNAVAILABLE"]);
});
test("with nobody eligible the exam stays unassigned and the note says a person must decide", () => {
  const p = proposeReaders(exam, []);
  assert.equal(p.proposedReaderId, null); assert.match(p.note, /person must decide/);
});
test("a tie on workload is broken by id, so the same input always gives the same answer", () => {
  assert.equal(proposeReaders(exam, [r("z", { openReads: 1 }), r("m", { openReads: 1 })]).proposedReaderId, "m");
});
