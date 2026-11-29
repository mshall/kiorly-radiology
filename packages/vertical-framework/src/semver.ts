/** Minimal semver: x.y.z, ranges ">=a.b.c <d.e.f", "^a.b.c", exact. No prerelease support (rejected on purpose). */
export type Semver = readonly [number, number, number];

export function parseSemver(v: string): Semver | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compareSemver(a: Semver, b: Semver): number {
  for (let i = 0; i < 3; i++) {
    const d = (a[i] as number) - (b[i] as number);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Returns null when the range itself is malformed (callers treat that as a validation issue). */
export function satisfies(version: string, range: string): boolean | null {
  const v = parseSemver(version);
  if (!v) return null;
  const parts = range.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  for (const raw of parts) {
    let m: RegExpExecArray | null;
    if ((m = /^\^(\d+\.\d+\.\d+)$/.exec(raw))) {
      const base = parseSemver(m[1] as string) as Semver;
      const upper: Semver = base[0] > 0 ? [base[0] + 1, 0, 0] : [0, base[1] + 1, 0];
      if (compareSemver(v, base) < 0 || compareSemver(v, upper) >= 0) return false;
    } else if ((m = /^(>=|>|<=|<|=)?(\d+\.\d+\.\d+)$/.exec(raw))) {
      const op = m[1] ?? "=";
      const c = compareSemver(v, parseSemver(m[2] as string) as Semver);
      const ok = op === ">=" ? c >= 0 : op === ">" ? c > 0 : op === "<=" ? c <= 0 : op === "<" ? c < 0 : c === 0;
      if (!ok) return false;
    } else return null;
  }
  return true;
}
