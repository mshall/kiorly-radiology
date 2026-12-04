import { ledgerExport, xlsxWriter } from "@kiorex/engines";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Deps } from "./deps.ts";

/**
 * S18 accountant export on the shared @kiorex/engines `ledgerExport`: one monthly file per branch in the same columns as every Kiorly product, with the
 * centre's own VAT categories (config `ledger_vat`, nothing ships: a line without a configured category is reported as a problem, never as zero VAT),
 * tax numbers as the centre recorded them, voided invoices as a negative credit note against the original. CSV (formula-safe, BOM) or .xlsx (engines
 * xlsxWriter, money exact from minor units). Records only: Kiorly files nothing with any tax authority (ADR-011). Ids, codes and amounts; no names.
 */
export interface LedgerVat { categories: ledgerExport.VatCategory[]; pricesIncludeVat: boolean; defaultCategory?: string; byCode?: Record<string, string>; orgTaxNo?: string; currency?: string }
export function checkLedgerVat(v: unknown): void {
  const c = v as LedgerVat; const bad = (m: string) => { throw new DomainError("INVALID_CONFIG", `ledger VAT: ${m}`); };
  if (!c || !Array.isArray(c.categories) || !c.categories.length || typeof c.pricesIncludeVat !== "boolean") bad("{ categories: [{code, rateBps, label}], pricesIncludeVat }");
  const codes = new Set<string>();
  for (const k of c.categories) { if (typeof k.code !== "string" || !k.code || !Number.isInteger(k.rateBps) || k.rateBps < 0 || k.rateBps > 10_000 || typeof k.label !== "string" || !k.label.trim()) bad("each category has a code, a rate 0 to 10000 basis points and a label"); codes.add(k.code); }
  if (c.defaultCategory !== undefined && !codes.has(c.defaultCategory)) bad("defaultCategory is not a configured category");
  for (const [code, cat] of Object.entries(c.byCode ?? {})) if (!codes.has(cat)) bad(`${code} maps to an unknown category ${cat}`);
  if (c.currency !== undefined && !/^[A-Z]{3}$/.test(c.currency)) bad("currency is an ISO 4217 code");
  if (c.orgTaxNo !== undefined && (typeof c.orgTaxNo !== "string" || c.orgTaxNo.length > 40)) bad("orgTaxNo is up to 40 characters");
}
const EXPONENT: Record<string, number> = { EGP: 2, SAR: 2, AED: 2, USD: 2, KWD: 3, BHD: 3, OMR: 3, JOD: 3 };
const MONEY = new Set(["net_amount", "vat_amount", "gross_amount"]);

export function accountantExportApi(d: Deps) {
  const { db } = d;
  async function build(p: Principal, q: { branchId?: unknown; month?: unknown }) {
    requirePermission(p, "radiology.finance.view");
    if (typeof q.branchId !== "string" || typeof q.month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month)) throw new DomainError("INVALID_INPUT", "branchId and month (YYYY-MM) are required");
    const branchId = q.branchId, month = q.month;
    return db.tenant(p.orgId, async (c) => {
      if (!(await c.query("select 1 from branches where id=$1", [branchId])).rowCount) throw new DomainError("NOT_FOUND", "branch");
      const cfg = ((await c.query("select value from config_versions where org_id=$1 and key='ledger_vat' order by version desc limit 1", [p.orgId])).rows[0]?.value as LedgerVat | undefined)
        ?? { categories: [], pricesIncludeVat: true };
      const currency = cfg.currency ?? "EGP"; const exponent = EXPONENT[currency] ?? 2;
      const from = `${month}-01T00:00:00.000Z`; const to = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString();
      const inv = (await c.query("select i.id, i.number, i.patient_key, i.status, i.issued_at from invoices i join bookings b on b.id=i.booking_id where b.branch_id=$1 and i.issued_at >= $2 and i.issued_at < $3 order by i.issued_at, i.number", [branchId, from, to])).rows;
      const lines = inv.length ? (await c.query("select invoice_id, code, description, amount_minor, payer from charge_items where invoice_id = any($1) order by created_at, id", [inv.map((r) => r.id)])).rows : [];
      const docs: ledgerExport.LedgerDoc[] = [];
      for (const r of inv) {
        const ls = lines.filter((l) => l.invoice_id === r.id);
        const docLines = ls.map((l, n) => ({ lineNo: n + 1, itemCode: l.code, description: String(l.description ?? l.code).slice(0, 200), quantity: 1, amountMinor: Number(l.amount_minor), vatCategory: cfg.byCode?.[l.code] ?? cfg.defaultCategory ?? "UNCONFIGURED" }));
        const base = { product: "RADIOLOGY" as const, orgRef: p.orgId, branchRef: branchId, docDate: new Date(r.issued_at).toISOString().slice(0, 10), customerRef: r.patient_key, currency, exponent, ...(cfg.orgTaxNo ? { orgTaxNo: cfg.orgTaxNo } : {}), ...(ls[0]?.payer ? { paymentMethod: String(ls[0].payer) } : {}) };
        docs.push({ ...base, docType: "INVOICE", docNo: r.number, lines: docLines });
        if (r.status === "VOIDED") docs.push({ ...base, docType: "CREDIT_NOTE", docNo: `${r.number}-CN`, relatedDocNo: r.number, lines: docLines });
      }
      const out = ledgerExport.buildExport(docs, { orgRef: p.orgId, branchRef: branchId, month }, { categories: cfg.categories, pricesIncludeVat: cfg.pricesIncludeVat, rounding: "LINE" });
      await audit(c, p.orgId, p.userId, "LEDGER_EXPORTED", "branch", branchId, { month, documents: docs.length, problems: out.problems.length });
      return { out, exponent, configured: cfg.categories.length > 0 };
    });
  }
  async function accountantExport(p: Principal, q: { branchId?: unknown; month?: unknown }) {
    const { out, configured } = await build(p, q);
    return { columns: ledgerExport.LEDGER_EXPORT_COLUMNS, rows: out.rows, totals: out.totals, problems: out.problems, vatConfigured: configured };
  }
  async function accountantExportCsv(p: Principal, q: { branchId?: unknown; month?: unknown }) { return (await build(p, q)).out.csv; }
  async function accountantExportXlsx(p: Principal, q: { branchId?: unknown; month?: unknown }) {
    const { out, exponent } = await build(p, q);
    const cols = ledgerExport.LEDGER_EXPORT_COLUMNS;
    const toMinor = (s: string) => (s === "" ? null : Math.round(Number(s) * 10 ** exponent));
    const rows = out.rows.map((r) => cols.map((k) => (MONEY.has(k) ? toMinor(r[k]) : k === "quantity" ? Number(r[k]) : k === "vat_rate" ? (r[k] === "" ? null : Number(r[k]) / 100) : k === "doc_date" ? r[k] : r[k])));
    const columns = cols.map((k) => ({ header: k, kind: (MONEY.has(k) ? "money" : k === "quantity" ? "number" : k === "vat_rate" ? "percent" : k === "doc_date" ? "date" : "text") as never, ...(MONEY.has(k) ? { exponent } : {}) }));
    const sheets: xlsxWriter.XlsxSheet[] = [{ name: "Ledger", columns, rows, freezeHeader: true, autoFilter: true }];
    if (out.problems.length) sheets.push({ name: "Problems", columns: [{ header: "problem", kind: "text" }], rows: out.problems.map((x) => [x]), freezeHeader: true, autoFilter: false });
    return xlsxWriter.xlsxWorkbook(sheets);
  }
  return { accountantExport, accountantExportCsv, accountantExportXlsx };
}
