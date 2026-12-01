// E50 Observability: service-level objectives with burn-rate alerting, computed from this process's own request counts (one hour kept, per-minute buckets).
// Product-local implementation of the platform/engines/slo.ts contract (same maths, same thresholds). Scope is stated in every answer: this process, last hour,
// not fleet availability; a true multi-window SLO needs the load balancer metrics (observability stack decision, still open).
export interface Slo { name: string; target: number; windowDays: number }
export interface Counts { good: number; total: number }
export interface Alert { severity: "PAGE" | "TICKET" | "NONE"; reason: string }
export const sli = (c: Counts): number => (c.total === 0 ? 1 : c.good / c.total);
export const burnRate = (slo: Slo, c: Counts): number => { const b = 1 - slo.target; return b === 0 ? (sli(c) < 1 ? Infinity : 0) : (1 - sli(c)) / b; };
const r2 = (n: number) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : n);
/** Page on 14.4x over 1 h and 5 min; ticket on 6x over the retained hour and 30 min. */
export function evaluateRetained(slo: Slo, w: { m5: Counts; m30: Counts; h1: Counts }): Alert & { burn: { m5: number; m30: number; h1: number } } {
  const burn = { m5: r2(burnRate(slo, w.m5)), m30: r2(burnRate(slo, w.m30)), h1: r2(burnRate(slo, w.h1)) };
  if (burn.h1 >= 14.4 && burn.m5 >= 14.4) return { severity: "PAGE", reason: "fast burn (14.4x over 1 h and 5 min)", burn };
  if (burn.h1 >= 6 && burn.m30 >= 6) return { severity: "TICKET", reason: "slow burn (6x over the retained hour and 30 min; a true 6 h window needs the load balancer metrics)", burn };
  return { severity: "NONE", reason: "within budget", burn };
}
export const SLOS: Slo[] = [{ name: "api-availability", target: 0.999, windowDays: 30 }, { name: "api-latency-under-500ms", target: 0.99, windowDays: 30 }];
export const SLOW_MS = 500;

export class RollingStats {
  private buckets = new Map<number, { total: number; errors: number; slow: number }>();
  /** A 5xx counts against availability; a request slower than 500 ms counts against latency. 4xx is the caller's mistake and counts as good. */
  record(status: number, ms: number, nowMs = Date.now()): void {
    const k = Math.floor(nowMs / 60_000); const b = this.buckets.get(k) ?? { total: 0, errors: 0, slow: 0 };
    b.total++; if (status >= 500) b.errors++; if (ms > SLOW_MS) b.slow++; this.buckets.set(k, b);
    for (const old of this.buckets.keys()) if (old < k - 61) this.buckets.delete(old);
  }
  private sum(minutes: number, nowMs: number, f: (b: { total: number; errors: number; slow: number }) => number): Counts {
    const k = Math.floor(nowMs / 60_000); let total = 0, bad = 0;
    for (const [m, b] of this.buckets) if (m > k - minutes && m <= k) { total += b.total; bad += f(b); }
    return { good: total - bad, total };
  }
  report(nowMs = Date.now()) {
    const windows = (f: (b: { total: number; errors: number; slow: number }) => number) => ({ m5: this.sum(5, nowMs, f), m30: this.sum(30, nowMs, f), h1: this.sum(60, nowMs, f) });
    const avail = windows((b) => b.errors), lat = windows((b) => b.slow);
    return {
      scope: "this process only, last 60 minutes; not fleet availability",
      slos: [{ slo: SLOS[0]!, sli: sli(avail.h1), requests: avail.h1.total, ...evaluateRetained(SLOS[0]!, avail) }, { slo: SLOS[1]!, sli: sli(lat.h1), requests: lat.h1.total, ...evaluateRetained(SLOS[1]!, lat) }],
    };
  }
}
