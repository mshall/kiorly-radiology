/**
 * Previous spellings of the OperatingContext input fields. Consumers on the pinned framework 1.15.0 (the workspace registry, sibling
 * products) still send them; the resolver reads both. Removed with the framework 2.0.0 cutover.
 */
export const PREVIOUS_CONNECTIVITY_FIELD = "kiorex";
export const PREVIOUS_REACHABLE_FIELD = "kiorexReachable";

/** Connectivity of a context that may come from a caller on the previous contract. */
export function connectivityOf(ctx: object): unknown {
  const c = ctx as Record<string, unknown>;
  return c.kiorly ?? c[PREVIOUS_CONNECTIVITY_FIELD];
}
export function reachableOf(ctx: object): unknown {
  const c = ctx as Record<string, unknown>;
  return c.kiorlyReachable ?? c[PREVIOUS_REACHABLE_FIELD];
}
