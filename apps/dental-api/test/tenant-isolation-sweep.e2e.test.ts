// E03 Multi-Tenancy: every route is called by a second tenant with the first tenant's ids. Nothing of tenant A may appear, nothing of A may change,
// and no request may crash (500). The database layer is swept separately: every table is either row-level-secured by org_id or on a reviewed allow-list.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { dentalManifest } from "@kiorly/dental-domain";
import { buildSite, createWorld, iso, ok, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import type { Principal } from "../src/auth.ts";

let w: World; let A: Site; let B: Site;
const ids = { patient: "zzA-patient", plan: "zzA-plan", exam: "zzA-exam", note: "zzA-note", appt: "zzA-appt", invoice: "zzA-invoice", chair: "zzA-chair", recall: "zzA-recall", wo: "zzA-wo", consent: "zzA-consent" };
before(async () => {
  w = await createWorld();
  A = await buildSite(w, { label: "isoa" }); B = await buildSite(w, { label: "isob" });
  const dr = who.dentist(A.orgId), adm = who.admin(A.orgId), bill = { ...who.viewer(A.orgId), userId: "bill-1", permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"] };
  ok(await w.call({ ...dr, permissions: [...dr.permissions, "dental.front_desk"] }, "POST", "/v1/patients", { patientRef: ids.patient, dob: "1980-02-02", profile: { fullName: "ZZLEAKMARKER Alpha", phone: "01099990000", locale: "en", messagingOptIn: false, allergies: [], conditions: [], medications: [] } }));
  ok(await w.call(adm, "POST", "/v1/chairs", { chairId: ids.chair, branchId: "b1", label: "ZZLEAKMARKER chair" }));
  ok(await w.call(dr, "POST", "/v1/notes", { noteId: ids.note, patientRef: ids.patient, body: { subjective: "ZZLEAKMARKER subjective", objective: "o", assessment: "a", plan: "p" } }));
  ok(await w.call(dr, "POST", "/v1/exams", { examId: ids.exam, patientRef: ids.patient, dentition: "PERMANENT" }));
  ok(await w.call(dr, "PUT", `/v1/exams/${ids.exam}/teeth/16`, { findings: [{ condition: "CARIES", surfaces: ["O"] }] }));
  ok(await w.call(adm, "PUT", "/v1/config/fee-schedule", { currency: "EGP", pricesMinor: { "KD-EXAM": 30000 } }));
  ok(await w.call(bill, "POST", "/v1/invoices", { invoiceId: ids.invoice, patientRef: ids.patient, extraLines: [{ code: "KD-EXAM" }] }));
  ok(await w.call(bill, "POST", `/v1/invoices/${ids.invoice}/issue`, {}));
  ok(await w.call(bill, "POST", `/v1/invoices/${ids.invoice}/payments`, { amountMinor: 10000, method: "CASH", reference: "ZZLEAKMARKER-receipt" }));
  ok(await w.call({ ...dr, permissions: [...dr.permissions, "dental.front_desk"] }, "POST", "/v1/appointments", { appointmentId: ids.appt, patientRef: ids.patient, chairId: A.chair, dentistId: "dr-1", reason: "ZZLEAKMARKER visit", start: iso("09"), end: iso("09", "30") }));
});
after(async () => { await w.close(); });

/** Tables that carry no org_id on purpose. Each entry says why; a new table must be added here or get row level security. */
const NO_ORG_ID: Record<string, string> = { schema_migrations: "migration bookkeeping, no tenant data", organizations: "the tenant root; RLS on id" };

const ownerRows = async (sql: string, args: unknown[] = []) => (await w.db.system((c) => c.query(sql, args))).rows;
const orgTables = async () => (await ownerRows("select table_name from information_schema.columns where table_schema='public' and column_name='org_id' order by 1")).map((r) => r.table_name as string);
async function digest(org: string): Promise<string> {
  const h = createHash("sha256");
  for (const t of await orgTables()) h.update(t + JSON.stringify((await ownerRows(`select x::text as r from ${t} x where org_id=$1 order by 1`, [org])).map((r) => r.r)));
  return h.digest("hex");
}

test("database layer: every table is row-level secured by org_id or on the reviewed allow-list; tenant B sees none of A's rows", async () => {
  const all = (await ownerRows("select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'")) as { relname: string; relrowsecurity: boolean }[];
  const withOrg = new Set(await orgTables());
  for (const t of all) {
    if (withOrg.has(t.relname)) assert.ok(t.relrowsecurity, `${t.relname} has org_id but no row level security`);
    else assert.ok(NO_ORG_ID[t.relname], `table ${t.relname} has no org_id and is not on the allow-list`);
  }
  let withData = 0;
  for (const t of withOrg) {
    const own = await w.db.tenant(A.orgId, async (c) => Number((await c.query(`select count(*) n from ${t}`)).rows[0].n));
    const seenByB = await w.db.tenant(B.orgId, async (c) => (await c.query(`select distinct org_id from ${t}`)).rows.map((r) => r.org_id as string));
    assert.ok(seenByB.every((o) => o === B.orgId), `${t}: tenant B sees rows of ${seenByB.join(",")}`);
    assert.equal(await w.db.tenant(B.orgId, async (c) => Number((await c.query(`select count(*) n from ${t} where org_id=$1`, [A.orgId])).rows[0].n)), 0, `${t}: filtering by A's id returns rows to B`);
    if (own > 0) withData++;
  }
  assert.ok(withData >= 12, `only ${withData} tables had data for A: the sweep needs richer fixtures`);
  await assert.rejects(w.db.tenant(B.orgId, (c) => c.query("insert into chairs(org_id,id,branch_id,label) values($1,'forged','b1','x')", [A.orgId])), /row-level security/);
});

const ALL_PERMS = dentalManifest.permissions.map((p) => p.key);
const intruder = (o: Partial<Principal> = {}): Principal => ({ userId: "intruder", orgId: B.orgId, role: "STAFF", permissions: ALL_PERMS, credentialStatus: "VERIFIED", ...o });

test("every route, called by tenant B with tenant A's identifiers: no leak, no change to A, no 500", async () => {
  const markers = ["ZZLEAKMARKER", "01099990000"]; const idMarkers = Object.values(ids);
  const before = await digest(A.orgId);
  const bodyOfA: Record<string, unknown> = { ...Object.fromEntries(Object.entries(ids).map(([k, v]) => [`${k}Id`, v])), patientRef: ids.patient, planId: ids.plan, examId: ids.exam, noteId: ids.note, appointmentId: ids.appt, invoiceId: ids.invoice, chairId: ids.chair, recallId: ids.recall, workOrderId: ids.wo, consentId: ids.consent, expectedRev: 1, reason: "sweep", amountMinor: 100, method: "CASH", start: iso("11"), end: iso("11", "30"), dob: "1990-01-01", enabled: true, items: [], extraLines: [{ code: "KD-EXAM" }], itemIds: [] };
  const token = w.tokens.sign(intruder(), 3600); let calls = 0; const problems: string[] = [];
  const routes = (w.server as unknown as { routeTable: { method: string; path: string; auth: boolean }[] }).routeTable;
  for (const r of routes) {
    if (r.path === "/v1/admin/organizations" && r.method === "POST") continue; // platform-admin provisioning (KIORLY_ADMIN only)
    const params = [...r.path.matchAll(/:[a-zA-Z]+/g)].length;
    const cands = params ? idMarkers : [""];
    for (const cand of cands) {
      const path = r.path.replace(/:[a-zA-Z]+/g, encodeURIComponent(cand));
      const q = r.method === "GET" ? `?q=ZZLEAK&from=2027-02-01&to=2027-03-01&patientRef=${ids.patient}&chairId=${ids.chair}&date=2027-02-11&minutes=30` : "";
      const res = await fetch(w.base + path + q, { method: r.method, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "idempotency-key": `sweep-key-${calls}` }, body: r.method === "GET" ? undefined : JSON.stringify(bodyOfA) });
      const text = await res.text(); calls++;
      if (res.status === 500) problems.push(`${r.method} ${path} answered 500: ${text.slice(0, 100)}`);
      for (const m of markers) if (text.includes(m)) problems.push(`${r.method} ${path} leaked ${m}`);
      if (!/^\/v1\/audit/.test(path)) for (const m of idMarkers) if (cand !== m && !Object.values(bodyOfA).includes(m) && text.includes(m)) problems.push(`${r.method} ${path} leaked identifier ${m}`);
    }
  }
  assert.equal(problems.length, 0, problems.slice(0, 15).join("\n"));
  assert.ok(calls > 400, `sweep made only ${calls} calls`);
  assert.equal(await digest(A.orgId), before, "tenant A's rows changed during B's requests");
});
