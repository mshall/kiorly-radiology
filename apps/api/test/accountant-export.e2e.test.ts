// S18 accountant export on engines ledgerExport: one branch and month in the shared columns; without the centre's VAT categories every line is a problem
// (never zero VAT); with them, VAT is carved out of inclusive prices; a voided invoice adds a negative credit note; CSV is formula-safe; .xlsx is a real
// workbook (zip with the sheet). Records only: nothing is filed with any tax authority.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let invoiceNo = "";
const fin = () => ({ ...who.admin(S.orgId), permissions: ["radiology.finance.view"] });
before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "acct" });
  const f = await fullFlow(w, S, { hh: "10" }); invoiceNo = (await w.app.issueInvoice(fin(), f.bookingId)).number;
});
after(async () => { await w?.close(); });
const month = () => new Date(w.now()).toISOString().slice(0, 7);
const issuedMonth = async () => (await w.db.system((c) => c.query("select to_char(issued_at at time zone 'UTC','YYYY-MM') m from invoices where number=$1", [invoiceNo]))).rows[0].m as string;

test("without VAT categories every line is reported, never exported as zero VAT; bad input refused", async () => {
  await rejectsCode(w.app.accountantExport(fin(), { branchId: S.branchId, month: "2027-13" }), "INVALID_INPUT");
  await rejectsCode(w.app.accountantExport(who.reception(S.orgId), { branchId: S.branchId, month: month() }), "FORBIDDEN");
  const r = await w.app.accountantExport(fin(), { branchId: S.branchId, month: await issuedMonth() });
  assert.equal(r.vatConfigured, false); assert.ok(r.problems.length >= 1); assert.ok(r.problems.some((x: string) => /UNCONFIGURED/.test(x)));
});

test("with the centre's categories: inclusive VAT per line, voided invoice as a negative credit note, CSV and xlsx", async () => {
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "ledger_vat" as never, { categories: [{ code: "STD", rateBps: 1400, label: "Standard" }], pricesIncludeVat: true, defaultCategory: "EXEMPT" }, "x"), "INVALID_CONFIG");
  await w.app.setConfig(who.admin(S.orgId), "ledger_vat" as never, { categories: [{ code: "STD", rateBps: 1400, label: "Standard 14%" }, { code: "EXEMPT", rateBps: 0, label: "Exempt" }], pricesIncludeVat: true, defaultCategory: "STD", orgTaxNo: "SYN-TAX-1" }, "synthetic accountant setup");
  await w.db.system((c) => c.query("update invoices set status='VOIDED' where number=$1", [invoiceNo]));
  const m = await issuedMonth();
  const r = await w.app.accountantExport(fin(), { branchId: S.branchId, month: m });
  assert.deepEqual(r.problems, []);
  const inv = r.rows.filter((x: any) => x.doc_type === "INVOICE"), cn = r.rows.filter((x: any) => x.doc_type === "CREDIT_NOTE");
  assert.equal(inv.length, cn.length); assert.equal(cn[0]!.related_doc_no, invoiceNo); assert.equal(inv[0]!.org_tax_no, "SYN-TAX-1");
  assert.equal(Number(inv[0]!.gross_amount) + Number(cn[0]!.gross_amount), 0, "the credit note cancels the invoice");
  assert.equal(Number(inv[0]!.net_amount) + Number(inv[0]!.vat_amount), Number(inv[0]!.gross_amount));
  const csv = await w.app.accountantExportCsv(fin(), { branchId: S.branchId, month: m }); assert.match(csv, /product/); assert.ok(!/\n=|,=/.test(csv));
  const x = await w.app.accountantExportXlsx(fin(), { branchId: S.branchId, month: m });
  assert.equal(x.subarray(0, 2).toString("latin1"), "PK", "a zip (xlsx) file"); assert.ok(x.includes(Buffer.from("xl/worksheets/sheet1.xml")));
});
