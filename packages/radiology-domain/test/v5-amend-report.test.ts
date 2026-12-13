import test from "node:test";
import assert from "node:assert/strict";
import {
  DomainError,
  applySignedRevision,
  createReport,
  openShareDocument,
  releaseReport,
  saveDraft,
  signReport,
  startRevision,
  verifySeal,
} from "../src/index.ts";
import type { ReportContent, Signer } from "../src/index.ts";

const T0 = "2026-12-13T08:00:00.000Z";
const T1 = "2026-12-13T09:00:00.000Z";
const T2 = "2026-12-13T10:00:00.000Z";
const content: ReportContent = { language: "en", technique: "XR", findings: "synthetic findings", impression: "synthetic impression" };
const radiologist: Signer = {
  userId: "rad-1",
  role: "RADIOLOGIST",
  credentialStatus: "VERIFIED",
  licenceExpiresAt: "2030-01-01T00:00:00.000Z",
  automated: false,
};
const code = (e: unknown) => (e instanceof DomainError ? e.code : (e as { code?: string }).code);

test("V5 P1 radiology amend report: original preserved, share follows released amendment, expired link refused; AI signer blocked", () => {
  const v1 = releaseReport(signReport(saveDraft(createReport("rep-v5", "rad-1", T0), content), radiologist, T1), "u", T1);
  assert.equal(v1.state.state, "RELEASED");
  assert.throws(
    () => signReport(saveDraft(createReport("rep-ai", "rad-1", T0), content, { aiAssisted: true }), { ...radiologist, role: "AI", automated: true }, T1),
    (e) => code(e) === "AUTOMATED_SIGNING_FORBIDDEN",
  );

  const { original, next } = startRevision(v1, "AMENDMENT", "laterality corrected (synthetic)", "rad-1", T1);
  assert.equal(original.state.state, "RELEASED");
  assert.equal(next.kind, "AMENDMENT");
  assert.equal(next.versionNo, 2);
  const v2signed = signReport(saveDraft(next, { ...content, findings: "left knee, synthetic correction" }), radiologist, T2);
  const v2 = releaseReport(v2signed, "u", T2);
  const v1after = applySignedRevision(original, v2signed, "rad-1", T2);
  assert.equal(v1after.state.state, "SUPERSEDED");
  assert.ok(verifySeal(v1after));
  assert.ok(verifySeal(v2));

  const share = {
    id: "sh-1",
    reportId: "rep-v5",
    versionNo: 1,
    audience: "REFERRER" as const,
    expiresAt: "2026-12-14T08:00:00.000Z",
    revokedAt: null,
  };
  const served = openShareDocument(share, [v1after, v2], T2);
  assert.equal(served.versionNo, 2);
  assert.equal(served.kind, "AMENDMENT");
  assert.throws(() => openShareDocument({ ...share, expiresAt: T0 }, [v1after, v2], T2), (e) => code(e) === "NOT_FOUND");
  assert.throws(() => openShareDocument({ ...share, revokedAt: T2 }, [v1after, v2], T2), (e) => code(e) === "NOT_FOUND");
});
