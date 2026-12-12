// Founder rule 12 Dec 2026: environment keys are KIORLY_*. A deployment that still carries the legacy KIOREX_* key keeps working:
// the new key wins, the legacy one is the fallback. New manifests write only the new key; the legacy fallback is removed once every
// environment has been re-rendered (runbook step).
export type EnvLike = Record<string, string | undefined>;

export function withKiorlyEnv<T extends EnvLike>(env: T): T {
  const out: EnvLike = { ...env };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    const m = /^(RM_)?KIOREX_(.+)$/.exec(k);
    if (!m) continue;
    const next = `${m[1] ?? ""}KIORLY_${m[2]}`;
    if (out[next] === undefined || out[next] === "") out[next] = v;
  }
  return out as T;
}
