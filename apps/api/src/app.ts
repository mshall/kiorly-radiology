import { setupApi } from "./setup.ts";
import { clinicalApi } from "./clinical.ts";
import { identityApi } from "./patient-identity.ts";
import type { Deps } from "./deps.ts";

/** Application facade: one object, used by HTTP, workers and tests. No presentation logic lives here or above. */
export function buildApp(d: Deps) {
  return { ...setupApi(d), ...clinicalApi(d), matchPatients: identityApi(d).matchPatients };
}
export type App = ReturnType<typeof buildApp>;
export type { Deps };
