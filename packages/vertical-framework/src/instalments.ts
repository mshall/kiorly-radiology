/**
 * S05 instalment schedules and treatment financing records, KVF ledger addition (KVF 1.4). A schedule splits an invoice balance into dated instalments
 * (an ortho case of EGP 30,000 in 12 months) and reports which are paid, due and overdue from the payments the product already recorded.
 * It is a RECORD: no money is stored, nothing is charged automatically (recurring charging stays OFF under live payments), no interest is computed.
 * Amounts are whole minor units; the rounding remainder goes to the first instalment so the total is exact.
 */
import { DomainError } from "./errors.ts";

const bad = (m: string) => new DomainError("INVALID_INPUT", m);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type Frequency = "WEEKLY" | "MONTHLY";
export interface InstalmentPlanInput { planRef: string; invoiceRef: string; currency: string; totalMinor: number; depositMinor?: number; count: number; frequency: Frequency; firstDueDate: string; graceDays?: number }
export interface Instalment { n: number; dueDate: string; amountMinor: number }
export interface InstalmentPlan extends Omit<InstalmentPlanInput, "graceDays"> { graceDays: number; instalments: Instalment[] }

/** Calendar add that keeps the day of month where it exists (31 Jan + 1 month = 28/29 Feb). */
function addPeriod(date: string, n: number, f: Frequency): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  if (f === "WEEKLY") return new Date(Date.UTC(y, m - 1, d + 7 * n)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

export function makeInstalmentPlan(i: InstalmentPlanInput): InstalmentPlan {
  if (!i.planRef || !i.invoiceRef) throw bad("planRef and invoiceRef are required");
  if (!/^[A-Z]{3}$/.test(i.currency)) throw bad("currency must be a 3-letter code");
  if (!Number.isInteger(i.totalMinor) || i.totalMinor <= 0) throw bad("totalMinor must be a positive whole amount");
  const deposit = i.depositMinor ?? 0;
  if (!Number.isInteger(deposit) || deposit < 0 || deposit >= i.totalMinor) throw bad("the deposit must be a whole amount below the total");
  if (!Number.isInteger(i.count) || i.count < 1 || i.count > 60) throw bad("count must be 1 to 60 instalments");
  if (!DAY.test(i.firstDueDate) || !Number.isFinite(Date.parse(i.firstDueDate))) throw bad("firstDueDate must be YYYY-MM-DD");
  const grace = i.graceDays ?? 0; if (!Number.isInteger(grace) || grace < 0 || grace > 60) throw bad("graceDays must be 0 to 60");
  const rest = i.totalMinor - deposit, base = Math.floor(rest / i.count), extra = rest - base * i.count;
  const instalments = Array.from({ length: i.count }, (_, k) => ({ n: k + 1, dueDate: addPeriod(i.firstDueDate, k, i.frequency), amountMinor: base + (k === 0 ? extra : 0) }));
  return { planRef: i.planRef, invoiceRef: i.invoiceRef, currency: i.currency, totalMinor: i.totalMinor, depositMinor: deposit, count: i.count, frequency: i.frequency, firstDueDate: i.firstDueDate, graceDays: grace, instalments };
}

export type InstalmentStatus = "PAID" | "PART_PAID" | "DUE" | "OVERDUE" | "UPCOMING";
/**
 * Where each instalment stands on `today`, from the total actually paid on the invoice (payments minus refunds, as the product's ledger says).
 * Money paid covers the deposit first, then instalments in order. DUE = due date reached within grace; OVERDUE = past grace and not fully paid.
 */
export function instalmentStatus(p: InstalmentPlan, paidMinor: number, today: string): { rows: (Instalment & { paidMinor: number; status: InstalmentStatus })[]; depositPaid: boolean; overdueMinor: number; nextDue: Instalment | null; settled: boolean } {
  if (!Number.isInteger(paidMinor) || paidMinor < 0) throw bad("paidMinor must be a whole amount");
  if (!DAY.test(today)) throw bad("today must be YYYY-MM-DD");
  let left = paidMinor - (p.depositMinor ?? 0); const depositPaid = left >= 0; left = Math.max(0, left);
  const graceEnd = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + p.graceDays * 86_400_000).toISOString().slice(0, 10);
  const rows = p.instalments.map((x) => {
    const paid = Math.min(left, x.amountMinor); left -= paid;
    const status: InstalmentStatus = paid === x.amountMinor ? "PAID" : today > graceEnd(x.dueDate) ? "OVERDUE" : today >= x.dueDate ? "DUE" : paid > 0 ? "PART_PAID" : "UPCOMING";
    return { ...x, paidMinor: paid, status };
  });
  return { rows, depositPaid, overdueMinor: rows.filter((r) => r.status === "OVERDUE").reduce((s, r) => s + r.amountMinor - r.paidMinor, 0), nextDue: rows.find((r) => r.status !== "PAID") ?? null, settled: rows.every((r) => r.status === "PAID") && depositPaid };
}
