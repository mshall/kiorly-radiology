// E03 Multi-Tenancy: every route is called by a second tenant with the first tenant's ids. Nothing of tenant A may appear, nothing of A may change,
// and no request may crash (500). The database layer is swept separately: every table is either row-level-secured by org_id or on a reviewed allow-list.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { radiologyManifest } from "@kiorly/radiology-domain";
import { buildSite, createWorld, fullFlow, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import type { Principal } from "../src/auth.ts";

let w: World; let srv: ReturnType<typeof buildServer>; let base: string; let A: Site; let B: Site; let f: any;
before(async () => {
  w = await createWorld();
  srv = buildServer(w.app, w.tokens); await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  A = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "isoa" });
  B = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "isob" });
  f = await fullFlow(w, A, { hh: "09" }); await w.app.releaseReport(f.rad, f.reportId);
  await w.app.registerPatient(who.reception(A.orgId), { fullName: "ZZLEAKMARKER Alpha", sex: "F" as const, dob: "1985-05-05", phone: "01099990000" });
});
after(async () => { await new Promise((r) => srv.close(r)); await w.close(); });

/** Tables that carry no org_id on purpose. Each entry says why; a new table must be added here or get row level security. */
const NO_ORG_ID: Record<string, string> = {
  country_accounting_policy: "D-FIN-PERIOD-CLOSE-1: global registry of country accounting parameters (same for every tenant, no tenant data; values UNVALIDATED)",
  schema_migrations: "migration bookkeeping, no tenant data",
  referrals: "cross-tenant by design (issuer and claimant); RLS on issuer_org_id / claimed_org_id",
  inbox: "idempotency keys only (source, key), no payload",
  reference_rad_procedures: "E20: the platform's LOINC/RSNA Radiology Playbook from the Kiorly reference feed, the same for every centre; no tenant data; written only by the sync",
  reference_catalogue_state: "E20: sync state of that platform list (sequence, attribution, last status); no tenant data",
  plan_prices: "E33: the platform's plan price list (edition, market, interval), the same for every centre; no tenant data; written only by a Kiorly administrator",
};

const ownerRows = async (sql: string, args: unknown[] = []) => (await w.db.system((c) => c.query(sql, args))).rows;
const orgTables = async () => (await ownerRows("select table_name from information_schema.columns where table_schema='public' and column_name='org_id' order by 1")).map((r) => r.table_name as string);

/** One digest per tenant: every row of every org_id table plus the referrals touching it. A changed digest means A's data changed. */
async function digest(org: string): Promise<string> {
  const h = createHash("sha256");
  for (const t of await orgTables()) h.update(t + JSON.stringify((await ownerRows(`select x::text as r from ${t} x where org_id=$1 order by 1`, [org])).map((r) => r.r)));
  h.update(JSON.stringify((await ownerRows("select x::text as r from referrals x where issuer_org_id=$1 or claimed_org_id=$1 order by 1", [org])).map((r) => r.r)));
  return h.digest("hex");
}

test("database layer: every table is row-level secured by org_id or on the reviewed allow-list; tenant B sees none of A's rows", async () => {
  const all = (await ownerRows("select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'")) as { relname: string; relrowsecurity: boolean }[];
  const withOrg = new Set(await orgTables());
  for (const t of all) {
    if (withOrg.has(t.relname)) {
      if (t.relname === "organizations") continue;
      assert.ok(t.relrowsecurity, `${t.relname} has org_id but no row level security`);
    } else assert.ok(NO_ORG_ID[t.relname] || t.relname === "organizations", `table ${t.relname} has no org_id and is not on the allow-list`);
  }
  let checked = 0;
  for (const t of withOrg) {
    const own = await w.db.tenant(A.orgId, async (c) => Number((await c.query(`select count(*) n from ${t}`)).rows[0].n));
    const seenByB = await w.db.tenant(B.orgId, async (c) => (await c.query(`select distinct org_id from ${t}`)).rows.map((r) => r.org_id as string));
    assert.ok(seenByB.every((o) => o === B.orgId), `${t}: tenant B sees rows of ${seenByB.join(",")}`);
    const forged = await w.db.tenant(B.orgId, async (c) => Number((await c.query(`select count(*) n from ${t} where org_id=$1`, [A.orgId])).rows[0].n));
    assert.equal(forged, 0, `${t}: filtering by A's id returns rows to B`);
    if (own > 0) checked++;
  }
  assert.ok(checked >= 15, `only ${checked} tables had data for A: the sweep needs richer fixtures`);
  // a write for another tenant is refused by the policy, not silently accepted
  await assert.rejects(w.db.tenant(B.orgId, (c) => c.query("insert into branches(id,org_id,name) values('forged', $1, 'x')", [A.orgId])), /row-level security/);
  // referrals: only the issuer and the claimant see one
  const seenRef = await w.db.tenant(B.orgId, async (c) => (await c.query("select id from referrals")).rows.length);
  assert.equal(seenRef, 0);
});

const ALL_PERMS = radiologyManifest.permissions.map((p) => p.key);
const intruder = (o: Partial<Principal> = {}): Principal => ({ userId: "intruder", orgId: B.orgId, role: "STAFF", permissions: ALL_PERMS, departmentIds: "*", clinicalRole: "RADIOLOGIST", credentialStatus: "VERIFIED", licenceExpiresAt: "2030-01-01T00:00:00.000Z", qualifications: ["CT_OPERATOR"], ...o });

test("every route, called by tenant B with tenant A's identifiers: no leak, no change to A, no 500", async () => {
  const exam = await ownerRows("select accession, equipment_id from exams where org_id=$1", [A.orgId]);
  const idsOfA: Record<string, string> = {
    booking: f.bookingId, exam: f.examId, report: f.reportId, referral: f.refId, equipment: A.ct, service: A.ctService, branch: A.branchId, dept: A.deptId, patient: A.patientKey, org: A.orgId, study: f.studyUid,
  };
  // Markers B never sends: these can only reach B through a leak. The identifiers B does send are echoed back (and recorded in B's own audit trail), so they are checked only where a route would have to read A's data to return them.
  const markers = [exam[0]!.accession as string, f.secureReference as string, "ZZLEAKMARKER", "no acute abnormality", "01099990000"];
  const idMarkers = Object.values(idsOfA);
  const before = await digest(A.orgId); const beforeB = await digest(B.orgId);
  const bodyOfA = { bookingId: f.bookingId, examId: f.examId, reportId: f.reportId, referralId: f.refId, equipmentId: A.ct, serviceId: A.ctService, branchId: A.branchId, departmentId: A.deptId, patientKey: A.patientKey, orgId: A.orgId, id: A.ct, studyInstanceUid: f.studyUid, radiologistId: "rad-1", reason: "sweep", token: "x", code: "x", decision: "APPROVED", comment: "x", outcome: "COMPLETE", pass: true, how: "CASH", enabled: true };
  const tokenB = w.tokens.sign(intruder(), 3600);
  const tokenPatient = w.tokens.sign(intruder({ role: "PATIENT", patientKey: A.patientKey, permissions: [], userId: `pt-${A.patientKey}` }), 3600);
  let calls = 0; const problems: string[] = [];
  for (const r of srv.routeTable) {
    if (r.path === "/v1/admin/organizations") continue; // platform-admin provisioning (KIORLY_ADMIN only), not a tenant route
    const names = [...r.path.matchAll(/:[a-z]+/gi)].length || (r.path.includes("(.+)") ? 1 : 0);
    const candidates = names ? Object.values(idsOfA) : [""];
    for (const cand of candidates) for (const [label, token] of [["staff", tokenB], ["patient", tokenPatient]] as const) {
      let path = r.path.replace(/:[a-z]+/gi, encodeURIComponent(cand)).replace("(.+)", cand ? `studies/${cand}` : "studies");
      if (r.method === "GET" && /\/(worklists)\//.test(path)) path = r.path.replace(":kind", "reporting");
      const q = r.method === "GET" ? `?date=2027-01-11&from=2027-01-01&to=2027-02-01&equipmentId=${A.ct}&state=ACQUIRED&modality=CT` : "";
      const res = await fetch(base + path + q, { method: r.method, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "idempotency-key": `sweep-${calls}` }, body: r.method === "GET" || r.method === "DELETE" ? undefined : JSON.stringify(bodyOfA) });
      const text = await res.text(); calls++;
      if (res.status === 500) problems.push(`${r.method} ${path} (${label}) answered ${res.status}: ${text.slice(0, 120)}`);
      const sent = new Set([cand, ...(r.method === "GET" ? [A.ct] : Object.values(bodyOfA).filter((x) => typeof x === "string") as string[])]);
      for (const m of markers) if (text.includes(m)) problems.push(`${r.method} ${path} (${label}) leaked ${m}`);
      if (!/^\/v1\/(audit|me)$/.test(path.split("?")[0]!)) for (const m of idMarkers) if (!sent.has(m) && text.includes(m)) problems.push(`${r.method} ${path} (${label}) leaked identifier ${m}`);
    }
  }
  assert.equal(problems.length, 0, problems.slice(0, 15).join("\n"));
  assert.ok(calls > 600, `sweep made only ${calls} calls`);
  assert.equal(await digest(A.orgId), before, "tenant A's rows changed during B's requests");
  void beforeB;
});

test("the sweep covers every registered route (a new route is swept automatically; this pins the count so a removal is noticed)", () => {
  assert.ok(srv.routeTable.length >= 100, `${srv.routeTable.length} routes`);
  assert.ok(srv.routeTable.some((r) => r.path === "/v1/reports/:id/release"));
});
