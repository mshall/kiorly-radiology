import { makeOp } from "./core.ts";
import type { Deps } from "./core.ts";
import { adminApi } from "./admin.ts";
import { chartsApi } from "./charts.ts";
import { plansApi } from "./plans.ts";
import { clinicOpsApi } from "./clinicops.ts";
import { mobileApi } from "./mobile.ts";

/** Application facade: one object, used by HTTP, workers and tests. Every rule lives in @kiorly/dental-domain; this layer gates, persists and records. */
export function buildApp(d: Deps) {
  const op = makeOp(d);
  return { ...adminApi(d, op), ...chartsApi(op), plans: plansApi(op), ...clinicOpsApi(d, op), ...mobileApi(d) };
}
export type App = ReturnType<typeof buildApp>;
export type { Deps };
