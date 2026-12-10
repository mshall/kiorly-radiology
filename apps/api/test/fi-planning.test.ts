import { test } from "node:test";
import assert from "node:assert/strict";
import { alreadyCounted, briefingPeriod } from "../src/fi-planning.ts";

test("a source record counts toward one verified action only, and a briefing covers complete days", () => {
  const action = (id: string, status: string, sourceId: string) => ({ id, status, measurement: { sources: [{ sourceType: "exam", sourceId }] } }) as never;
  assert.equal(alreadyCounted(action("b", "MEASURED", "e1"), [action("a", "VERIFIED", "e1")]), "a");
  assert.equal(alreadyCounted(action("b", "MEASURED", "e1"), [action("a", "COMPENSATED", "e1"), action("c", "VERIFIED", "e2")]), null);
  assert.deepEqual(briefingPeriod("weekly", "2026-03-01"), { from: "2026-02-22", to: "2026-02-28" });
});
