import test from "node:test";
import assert from "node:assert/strict";
import { readRedeemPatientRef } from "../src/kiorly-passport.client.ts";

test("redeem response: the new key wins; the old key is read only by the TEMPORARY fallback", () => {
  assert.equal(readRedeemPatientRef({ kiorlyPatientRef: "kxpr_new", kiorexPatientRef: "kxpr_old" }), "kxpr_new");
  assert.equal(readRedeemPatientRef({ kiorlyPatientRef: "kxpr_new" }), "kxpr_new");
  // TEMPORARY: removed with the marketplace redeem rename PR (then this case becomes "undefined key is rejected")
  assert.equal(readRedeemPatientRef({ kiorexPatientRef: "kxpr_old" }), "kxpr_old");
});
