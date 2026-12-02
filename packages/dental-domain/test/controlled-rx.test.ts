import test from "node:test";
import assert from "node:assert/strict";
import { isControlled } from "@kiorex/erx-core";
import { draftRx, issueRx, rxControlledBlockers, DENTAL_CONFIG_DEFAULTS, validateDentalConfig } from "../src/index.ts";

/** E16 safety P0 in Dental: controlled and narcotic medicines are never issued as a prescription record or handed to eRx (shared rule @kiorex/erx-core assessControlled). */
const T = "2027-02-10T08:00:00.000Z";
const base = { dose: "50 mg", route: "ORAL" as const, frequency: "every 8 hours", durationDays: 3 };
const mk = (items: Parameters<typeof draftRx>[0]["items"], opts?: { controlledIngredients?: string[] }) => draftRx({ id: "r", patientRef: "p", prescriberId: "d", items, indication: "post-extraction pain", at: T }, { isControlled, ...opts });

test("an item flagged controlled is refused at draft (shared rule, basis FLAG)", () => {
  assert.throws(() => mk([{ drug: "Brand X", ...base, controlled: true }]), (e: { code?: string }) => e.code === "CONTROLLED_NOT_PERMITTED");
});
test("an item whose schedule text says anything but not-scheduled is refused (basis SCHEDULE)", () => {
  assert.throws(() => mk([{ drug: "Brand Y", ...base, schedule: "narcotic" }]), (e: { code?: string }) => e.code === "CONTROLLED_NOT_PERMITTED");
  assert.equal(mk([{ drug: "Ibuprofen", ...base, schedule: "OTC" }]).status, "DRAFT", "with the shared rule injected, OTC is not scheduled");
});
test("without the shared rule injected the domain is conservative: any schedule text blocks", () => {
  assert.throws(() => draftRx({ id: "r", patientRef: "p", prescriberId: "d", items: [{ drug: "Ibuprofen", ...base, schedule: "OTC" }], indication: "pain", at: T }), (e: { code?: string }) => e.code === "CONTROLLED_NOT_PERMITTED");
  assert.equal(draftRx({ id: "r", patientRef: "p", prescriberId: "d", items: [{ drug: "Ibuprofen", ...base }], indication: "pain", at: T }).status, "DRAFT");
});
test("a free-text drug on the organisation's controlled-ingredient list is refused (case-insensitive, word match); unknown is never an override", () => {
  assert.throws(() => mk([{ drug: "Paracetamol + CODEINE 30mg", ...base }], { controlledIngredients: ["codeine"] }), (e: { code?: string }) => e.code === "CONTROLLED_NOT_PERMITTED");
  assert.equal(mk([{ drug: "Amoxicillin", ...base }], { controlledIngredients: ["codeine"] }).status, "DRAFT");
  assert.equal(rxControlledBlockers([{ drug: "Tramadol", ...base }], ["tramadol"]).length, 1);
  assert.equal(rxControlledBlockers([{ drug: "Tramadolex", ...base }], ["tramadol"]).length, 1, "brand names that contain the ingredient are caught");
});
test("issue re-checks: a draft that became controlled under a newer list cannot be issued", () => {
  const r = mk([{ drug: "Tramadol 50", ...base }]);
  assert.throws(() => issueRx(r, true, T, { controlledIngredients: ["tramadol"], isControlled }), (e: { code?: string }) => e.code === "CONTROLLED_NOT_PERMITTED");
  assert.equal(issueRx(r, true, T).status, "ISSUED", "without a list a free-text drug is not detected (documented limitation; the Pharmacy re-checks its catalogue)");
});
test("config: the controlled list defaults to empty (no invented regulator list) and validates entries", () => {
  assert.deepEqual(DENTAL_CONFIG_DEFAULTS.controlledIngredients, []);
  assert.deepEqual(validateDentalConfig({ controlledIngredients: ["codeine"] }), []);
  assert.ok(validateDentalConfig({ controlledIngredients: [""] }).length);
});
