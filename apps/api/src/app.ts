import { setupApi } from "./setup.ts";
import { clinicalApi } from "./clinical.ts";
import { identityApi } from "./patient-identity.ts";
import { passportApi } from "./passport-scan.ts";
import { pacsIntegrationApi } from "./pacs-integration.ts";
import { driveIntegrationApi } from "./drive-integration.ts";
import type { Deps } from "./deps.ts";

/** Application facade: one object, used by HTTP, workers and tests. No presentation logic lives here or above. */
export function buildApp(d: Deps) {
  const setup = setupApi(d);
  const identity = identityApi(d);
  let issueImageAccess: (p: any, examId: string) => Promise<{ token: string; expiresInSeconds: number }> = async () => { throw new Error("not ready"); };
  const pacsInt = pacsIntegrationApi(d, { issueImageAccess: (p, id) => issueImageAccess(p, id) });
  const driveInt = driveIntegrationApi(d);
  // internal wiring: per-tenant PACS resolution and the report-release hooks (attach-back and Drive export are queued inside the release transaction, never sent from it)
  const wired: Deps = { ...d, pacsFor: pacsInt.pacsFor, onReportReleased: async (c, p, r) => { await pacsInt.onReportReleased(c, p, r); await driveInt.driveOnReportReleased(c, p, r); } };
  const clinical = clinicalApi(wired);
  issueImageAccess = clinical.issueImageAccess;
  const { onReportReleased: _o, ...pacsPublic } = pacsInt; void _o;
  const { driveOnReportReleased: _d, ...drivePublic } = driveInt; void _d;
  return { ...setup, ...clinical, matchPatients: identity.matchPatients, ...passportApi(d, setup.registerPatientCore, identity.matchPatients), ...pacsPublic, ...drivePublic };
}
export type App = ReturnType<typeof buildApp>;
export type { Deps };
