import { test } from "node:test";
import assert from "node:assert/strict";
import { applyLayout, toLayout } from "../src/layout.ts";

const items = [{ id: "a", critical: true }, { id: "b", critical: false }, { id: "c", critical: false }];
const must = (i: { critical: boolean }) => i.critical;

test("saved order and hiding apply; new items follow and retired ones are ignored", () => {
  const out = applyLayout(items, { version: 1, order: ["retired", "b", "a"], hidden: ["c", "gone"] }, must);
  assert.deepEqual(out.map((i) => [i.id, i.hidden]), [["b", false], ["a", false], ["c", true]]);
});

test("a mandatory item stays visible even if a stored layout hides it", () => {
  assert.equal(applyLayout(items, { version: 1, order: [], hidden: ["a"] }, must)[0]!.hidden, false);
});

test("an unknown or older stored shape shows the default", () => {
  for (const stored of [null, { version: 0, widgets: [] }, "x"]) assert.deepEqual(applyLayout(items, stored, must).map((i) => i.id), ["a", "b", "c"]);
});

test("saving refuses unknown items, hiding a mandatory item and malformed lists", () => {
  assert.throws(() => toLayout({ hidden: ["a"] }, ["a", "b"], ["a"]), RangeError);
  assert.throws(() => toLayout({ order: ["zzz"] }, ["a"], []), RangeError);
  assert.throws(() => toLayout({ order: "a" }, ["a"], []), RangeError);
  assert.deepEqual(toLayout({ order: ["b", "b"] }, ["b"], []), { version: 1, order: ["b"], hidden: [] });
});
