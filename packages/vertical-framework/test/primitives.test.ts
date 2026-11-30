// KVF 1.2 primitives: charting, multi-session plans, external work orders, state machine, scaffold AI flag fix.
import test from "node:test";
import assert from "node:assert/strict";
import {
  newDraft, setSite, signSnapshot, verifySeal, amend, diffSnapshots, validatePlanItems, planOrder, readyItems, recordSession, planProgress,
  externalWorkOrderMachine, WORK_ORDER_STATES, isWorkOrderOverdue, remakeCount, applyEvent, newTracked, checkMachine, renderVerticalScaffold, validateManifest, runConformance,
} from "../src/index.ts";
import type { PlanItemCore, VerticalManifest } from "../src/index.ts";

const T = "2027-01-10T08:00:00.000Z";

test("chart snapshot: draft edits, signature seals, signed is immutable, amendment is a new version with a reason", () => {
  let d = newDraft<{ c: string }>({ chartId: "c1", kind: "x", subjectRef: "p1", recordedBy: "u1", takenAt: T });
  d = setSite(d, "11", [{ c: "A" }]);
  const s = signSnapshot(d, "u1", T);
  assert.ok(verifySeal(s));
  assert.throws(() => setSite(s, "11", []), /cannot be edited/);
  assert.ok(!verifySeal({ ...s, findings: { "11": [{ c: "B" }] } }), "tampering breaks the seal");
  assert.throws(() => amend(s, " ", "u1", T), /reason/);
  const a = amend(s, "wrong surface", "u2", T);
  assert.equal(a.version, 2); assert.equal(a.supersedesVersion, 1); assert.equal(a.status, "DRAFT");
  const a2 = signSnapshot(setSite(setSite(a, "11", [{ c: "B" }]), "12", [{ c: "A" }]), "u2", T);
  const diff = diffSnapshots(s, a2);
  assert.deepEqual(diff.changed.map((c) => c.site), ["11", "12"]);
  assert.deepEqual(diff.changed[0]?.added, [{ c: "B" }]); assert.deepEqual(diff.changed[0]?.removed, [{ c: "A" }]);
  assert.throws(() => newDraft({ chartId: "c1", kind: "x", subjectRef: "p1", recordedBy: "u", takenAt: T, from: a }), /signed/);
});

test("plans: validation, dependency order, cycles, readiness, sessions and progress", () => {
  const it = (id: string, phase: number, n: number, deps: string[] = []): PlanItemCore => ({ id, phase, sessionsPlanned: n, sessionsDone: 0, dependsOn: deps, status: "PLANNED" });
  let items = [it("rct", 2, 2, ["scale"]), it("scale", 1, 1), it("crown", 3, 2, ["rct"])];
  assert.deepEqual(validatePlanItems(items), []);
  assert.deepEqual(planOrder(items), ["scale", "rct", "crown"]);
  assert.ok(validatePlanItems([it("a", 1, 1, ["b"]), it("b", 1, 1, ["a"])]).some((m) => /cycle/.test(m)));
  assert.ok(validatePlanItems([it("a", 0, 0, ["zz"])]).length >= 3);
  assert.deepEqual(readyItems(items).map((i) => i.id), ["scale"]);
  assert.throws(() => recordSession(items, "rct"), /blocked/);
  items = recordSession(items, "scale"); items = recordSession(items, "rct");
  assert.equal(items.find((i) => i.id === "rct")?.status, "IN_PROGRESS");
  items = recordSession(items, "rct");
  assert.deepEqual(planProgress(items), { items: 3, itemsDone: 2, sessionsPlanned: 5, sessionsDone: 3, percent: 60 });
  assert.throws(() => recordSession(items, "scale"), /is DONE/);
});

test("external work order machine: well formed, try-in and remake loops, overdue only while with the vendor", () => {
  assert.deepEqual(checkMachine(externalWorkOrderMachine, WORK_ORDER_STATES), []);
  let w = newTracked(externalWorkOrderMachine, "w1"); let k = 0;
  for (const e of ["send", "vendor_accept", "start_production", "ship", "receive", "try_in", "adjust", "ship", "receive", "request_remake", "start_production", "ship", "receive", "complete"] as const)
    w = applyEvent(externalWorkOrderMachine, w, e, { key: `k${k++}`, actor: "u", at: T }).entity;
  assert.equal(w.state, "COMPLETED"); assert.equal(remakeCount(w.history), 1);
  assert.throws(() => applyEvent(externalWorkOrderMachine, w, "cancel", { key: "x", actor: "u", at: T }), /terminal/);
  assert.equal(isWorkOrderOverdue("IN_PRODUCTION", "2027-01-01T00:00:00Z", T), true);
  assert.equal(isWorkOrderOverdue("RECEIVED", "2027-01-01T00:00:00Z", T), false);
});

test("scaffold with ai-integration now emits the AI flag and validates on generation (1.1 bug fixed)", async () => {
  const files = renderVerticalScaffold({ id: "acme", nameEn: "Acme", nameAr: "أكمي", capabilities: ["patient-management", "ai-integration"] });
  const src = files["packages/acme-domain/src/manifest.ts"] as string;
  assert.match(src, /"acme\.ai"/);
  const body = src.replace(/^import[^\n]*\n/, "").replace("export const acmeManifest: VerticalManifest =", "return").replace(/ as VerticalManifest\["capabilities"\]/, "");
  const m = new Function(body)() as VerticalManifest;
  assert.deepEqual(validateManifest(m), []);
  assert.ok(runConformance(m).passed);
});
