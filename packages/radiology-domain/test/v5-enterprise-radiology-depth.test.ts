import test from "node:test";
import assert from "node:assert/strict";
import {
  DomainError,
  applySignedRevision,
  checkDeviceAndRoom,
  createReport,
  openShareDocument,
  releaseReport,
  revokeShare,
  saveDraft,
  signReport,
  startRevision,
  verifySeal,
  type Signer,
} from "../src/index.ts";
import type { Equipment, Booking } from "../src/scheduling.ts";

const T0 = "2026-12-14T08:00:00.000Z";
const T1 = "2026-12-14T09:00:00.000Z";
const T2 = "2026-12-14T10:00:00.000Z";
const W = (start: string, end: string) => ({ start, end });

const radiologist: Signer = {
  userId: "rad-1",
  role: "RADIOLOGIST",
  credentialStatus: "VERIFIED",
  licenceExpiresAt: "2030-01-01T00:00:00.000Z",
  automated: false,
};
const content = { language: "en" as const, technique: "XR", findings: "synthetic", impression: "synthetic" };

const eq = (id: string): Equipment => ({
  id,
  branchId: "b1",
  modalities: ["CT"],
  status: "IN_SERVICE",
  maintenanceWindows: [],
  requiredQualification: "CT_OPERATOR",
  turnaroundMinutes: 10,
});

test("Enterprise §29: same room, different devices — second booking blocked; device buffer still applies", () => {
  const room = { id: "room-a", branchId: "b1" };
  const existingDevice: Booking[] = [{ id: "bk-1", equipmentId: "ct-1", start: "2026-12-14T09:00:00.000Z", end: "2026-12-14T09:30:00.000Z", active: true }];
  const existingRoom = [{ id: "bk-1", roomId: "room-a", start: "2026-12-14T09:00:00.000Z", end: "2026-12-14T09:30:00.000Z", active: true }];
  const blockers = checkDeviceAndRoom(eq("ct-2"), room, "CT", W("2026-12-14T09:10:00.000Z", "2026-12-14T09:40:00.000Z"), existingDevice, existingRoom, ["CT_OPERATOR"], "b1");
  assert.deepEqual(blockers, ["ROOM_CONFLICT"]);
  const deviceOnly = checkDeviceAndRoom(eq("ct-2"), room, "CT", W("2026-12-14T09:45:00.000Z", "2026-12-14T10:15:00.000Z"), existingDevice, [], ["CT_OPERATOR"], "b1");
  assert.equal(deviceOnly.length, 0);
});

test("Enterprise §29: amend preserves approved original seal; share follows amendment; revoke refuses access", () => {
  const v1 = releaseReport(signReport(saveDraft(createReport("rep-ent", "rad-1", T0), content), radiologist, T1), "u", T1);
  assert.ok(verifySeal(v1));

  const { original, next } = startRevision(v1, "AMENDMENT", "laterality corrected (synthetic)", "rad-1", T1);
  assert.equal(original.state.state, "RELEASED");
  const v2signed = signReport(saveDraft(next, { ...content, findings: "left, synthetic" }), radiologist, T2);
  const v2 = releaseReport(v2signed, "u", T2);
  const v1after = applySignedRevision(original, v2signed, "rad-1", T2);
  assert.equal(v1after.state.state, "SUPERSEDED");
  assert.ok(verifySeal(v1after), "superseded approved version remains sealed, not edited");

  const share = {
    id: "sh-ent",
    reportId: "rep-ent",
    versionNo: 1,
    audience: "REFERRER" as const,
    expiresAt: "2026-12-15T08:00:00.000Z",
    revokedAt: null,
  };
  assert.deepEqual(openShareDocument(share, [v1after, v2], T2), { versionNo: 2, kind: "AMENDMENT" });

  const revoked = revokeShare(share, T2);
  const code = (e: unknown) => (e instanceof DomainError ? e.code : (e as { code?: string }).code);
  assert.throws(() => openShareDocument(revoked, [v1after, v2], T2), (e) => code(e) === "NOT_FOUND");
  assert.throws(() => openShareDocument(revokeShare(revoked, T2), [v1after, v2], T2), (e) => code(e) === "NOT_FOUND");
});