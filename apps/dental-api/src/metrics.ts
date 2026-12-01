import { requestStats } from "@kiorex/engines";

/** Minimal Prometheus text exposition: request counts by route pattern and status class, a latency histogram, and gauges read at scrape time. No labels carry ids or PHI. */
export class Metrics {
  /** E50: rolling one-hour request statistics behind GET /v1/ops/slo and the burn-rate gauges. */
  readonly stats = new requestStats.ApiStats();
  private counts = new Map<string, number>();
  private buckets = [25, 50, 100, 250, 500, 1000, 2500];
  private hist = new Map<string, { n: number; sum: number; b: number[] }>();
  observe(method: string, route: string, status: number, ms: number): void {
    if (!/^\/(healthz|readyz|metrics)$/.test(route) && route !== "unmatched") this.stats.record(method, route, status, ms); // probes, scrapes and unknown paths are not user traffic
    const k = `${method}|${route}|${Math.floor(status / 100)}xx`; this.counts.set(k, (this.counts.get(k) ?? 0) + 1);
    const h = this.hist.get(route) ?? { n: 0, sum: 0, b: this.buckets.map(() => 0) }; h.n++; h.sum += ms; this.buckets.forEach((le, i) => { if (ms <= le) h.b[i]!++; }); this.hist.set(route, h);
  }
  render(gauges: Record<string, number>): string {
    const out = ["# TYPE kd_http_requests_total counter"];
    for (const [k, v] of this.counts) { const [m, r, c] = k.split("|"); out.push(`kd_http_requests_total{method="${m}",route="${r}",class="${c}"} ${v}`); }
    out.push("# TYPE kd_http_request_duration_ms histogram");
    for (const [r, h] of this.hist) { this.buckets.forEach((le, i) => out.push(`kd_http_request_duration_ms_bucket{route="${r}",le="${le}"} ${h.b[i]}`)); out.push(`kd_http_request_duration_ms_bucket{route="${r}",le="+Inf"} ${h.n}`, `kd_http_request_duration_ms_sum{route="${r}"} ${h.sum}`, `kd_http_request_duration_ms_count{route="${r}"} ${h.n}`); }
    out.push("# TYPE kd_slo_burn_rate gauge");
    for (const [w, b] of Object.entries(requestStats.availabilityReport(this.stats, { name: "api-availability", target: 0.999 }).alert.burn)) out.push(`kd_slo_burn_rate{slo="api-availability",window="${w}"} ${Number.isFinite(b) ? b : 1e9}`);
    for (const [g, v] of Object.entries(gauges)) out.push(`# TYPE ${g} gauge`, `${g} ${v}`);
    return out.join("\n") + "\n";
  }
}
