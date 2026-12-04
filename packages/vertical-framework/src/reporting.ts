/**
 * S09 management analytics, KVF `reporting` definitions (KVF 1.4): KPIs with an explicit numerator and denominator, computed per group (branch,
 * provider, resource, day), and a CSV export that cannot be turned into a spreadsheet formula. Pure: the product selects its own rows (tenant scoped)
 * and maps them to facts; dashboards, schedules and e-mails are the product's (and the hub's) job. A KPI with a zero denominator is "no data", never 0%.
 */
import { DomainError } from "./errors.ts";

/** One visit / booking fact. Durations in minutes, money in minor units. */
export interface VisitFact {
  branchRef: string; providerRef?: string; resourceRef?: string; day: string;
  state: "BOOKED" | "COMPLETED" | "NO_SHOW" | "CANCELLED"; bookedMinutes: number; chargedMinor?: number; collectedMinor?: number;
  /** Minutes the patient waited after check-in (queue), when known. */ waitMinutes?: number;
}
export interface Capacity { branchRef: string; resourceRef?: string; day: string; openMinutes: number }

export interface KpiDef { id: string; label: { en: string; ar: string }; unit: "PERCENT" | "MINOR" | "MINUTES" | "COUNT"; numerator: string; denominator: string }
export const KPI_DEFINITIONS: readonly KpiDef[] = [
  { id: "utilisation", label: { en: "Chair / room utilisation", ar: "نسبة استخدام الكرسي أو الغرفة" }, unit: "PERCENT", numerator: "booked minutes of completed visits", denominator: "open minutes" },
  { id: "no_show_rate", label: { en: "No-show rate", ar: "نسبة عدم الحضور" }, unit: "PERCENT", numerator: "no-shows", denominator: "visits that were due (completed + no-show)" },
  { id: "cancellation_rate", label: { en: "Cancellation rate", ar: "نسبة الإلغاء" }, unit: "PERCENT", numerator: "cancelled", denominator: "all bookings" },
  { id: "revenue_per_provider", label: { en: "Charges per provider", ar: "الإيراد لكل مقدّم خدمة" }, unit: "MINOR", numerator: "charges of completed visits", denominator: "providers with a completed visit" },
  { id: "collection_rate", label: { en: "Collection rate", ar: "نسبة التحصيل" }, unit: "PERCENT", numerator: "collected", denominator: "charged" },
  { id: "average_wait", label: { en: "Average wait after check-in", ar: "متوسط الانتظار بعد الوصول" }, unit: "MINUTES", numerator: "sum of waits", denominator: "visits with a recorded wait" },
];
export type KpiId = "utilisation" | "no_show_rate" | "cancellation_rate" | "revenue_per_provider" | "collection_rate" | "average_wait";
export interface KpiValue { id: KpiId; group: string; numerator: number; denominator: number; value: number | null }

const ratio = (n: number, d: number, pct: boolean): number | null => (d > 0 ? Math.round(((pct ? 100 : 1) * n * 100) / d) / 100 : null);
/** Every KPI for every group (`by` picks the grouping key; "all" is one group). */
export function computeKpis(facts: readonly VisitFact[], capacity: readonly Capacity[], by: "all" | "branchRef" | "providerRef" | "resourceRef" | "day" = "all"): KpiValue[] {
  const key = (x: object): string => (by === "all" ? "all" : String((x as Record<string, unknown>)[by] ?? "-"));
  const groups = [...new Set([...facts.map(key), ...(by === "providerRef" ? [] : capacity.map(key))])].sort();
  const out: KpiValue[] = [];
  for (const g of groups) {
    const f = facts.filter((x) => key(x) === g), cap = capacity.filter((x) => key(x) === g);
    const done = f.filter((x) => x.state === "COMPLETED"), noShow = f.filter((x) => x.state === "NO_SHOW").length, cancelled = f.filter((x) => x.state === "CANCELLED").length;
    const waits = done.filter((x) => typeof x.waitMinutes === "number");
    const charged = done.reduce((s, x) => s + (x.chargedMinor ?? 0), 0), collected = f.reduce((s, x) => s + (x.collectedMinor ?? 0), 0);
    const providers = new Set(done.map((x) => x.providerRef).filter(Boolean)).size;
    const push = (id: KpiId, n: number, d: number, pct: boolean) => out.push({ id, group: g, numerator: n, denominator: d, value: ratio(n, d, pct) });
    if (by !== "providerRef") push("utilisation", done.reduce((s, x) => s + x.bookedMinutes, 0), cap.reduce((s, x) => s + x.openMinutes, 0), true);
    push("no_show_rate", noShow, done.length + noShow, true);
    push("cancellation_rate", cancelled, f.length, true);
    push("revenue_per_provider", charged, providers, false);
    push("collection_rate", collected, charged, true);
    push("average_wait", waits.reduce((s, x) => s + x.waitMinutes!, 0), waits.length, false);
  }
  return out;
}

/** CSV (RFC 4180) with a leading quote on any cell that a spreadsheet would read as a formula (=, +, -, @, tab, carriage return). */
export function toCsv(header: readonly string[], rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  const cell = (v: string | number | null | undefined) => {
    if (v === null || v === undefined) return "";
    let s = String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  for (const r of rows) if (r.length !== header.length) throw new DomainError("INVALID_INPUT", "every row needs one cell per column");
  return [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
