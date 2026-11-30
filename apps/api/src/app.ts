import { setupApi } from "./setup.ts";
import { clinicalApi } from "./clinical.ts";
import { identityApi } from "./patient-identity.ts";
import { passportApi } from "./passport-scan.ts";
import type { Deps } from "./deps.ts";

/** Application facade: one object, used by HTTP, workers and tests. No presentation logic lives here or above. */
export function buildApp(d: Deps) {
  const setup = setupApi(d);
  const identity = identityApi(d);
  return { ...setup, ...clinicalApi(d), matchPatients: identity.matchPatients, ...passportApi(d, setup.registerPatientCore, identity.matchPatients) };
}
export type App = ReturnType<typeof buildApp>;
export type { Deps };
