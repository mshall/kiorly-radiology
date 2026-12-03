// UX audit (3 Dec 2026) defects in the technician journey, red then green: exams that need the technician (INCOMPLETE, TRANSFER_FAILED, STUDY_HOLD) were missing
// from the worklist, so the web's Repeat and retry actions could never appear; the list did not name the patient; a failed transfer could not be retried over
// HTTP (no route); the catalog did not list branches, so the facility licence screen had nothing to edit.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { buildSite, createWorld, fullFlow, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

let w: World; let S: Site; let base = ""; let srv: ReturnType<typeof buildServer>;
before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "wlux" });
  srv = buildServer(w.app, w.tokens); await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r())); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`; void createServer;
});
after(async () => { srv.close(); await w.close(); });
const call = async (p: any, method: string, path: string, body?: unknown) => { const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${w.tokens.sign(p, 600)}` }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const setState = (examId: string, state: string) => w.db.system((c) => c.query("update exams set state=$2 where id=$1", [examId, state]));

test("the technician worklist includes INCOMPLETE, TRANSFER_FAILED and STUDY_HOLD exams, and names the patient and the booked time", async () => {
  const ids: string[] = [];
  for (const [hh, st] of [["09", "INCOMPLETE"], ["10", "TRANSFER_FAILED"], ["11", "STUDY_HOLD"]] as const) { const f = await fullFlow(w, S, { hh, until: "acquired" }); await setState(f.examId, st); ids.push(f.examId); }
  const rows = (await call(who.tech(S.orgId), "GET", "/v1/worklists/technician")).body as any[];
  for (const id of ids) assert.ok(rows.some((r) => r.id === id), `exam ${id} is on the list`);
  const one = rows.find((r) => r.id === ids[0]); assert.equal(one.patient_name, "Synthetic Patient"); assert.match(one.starts_at, /^2027-01-11T09:00/);
});

test("a failed transfer can be retried over HTTP; only the technician may", async () => {
  const f = await fullFlow(w, S, { hh: "12", until: "acquired" }); await setState(f.examId, "TRANSFER_FAILED");
  assert.equal((await call(who.reception(S.orgId), "POST", `/v1/exams/${f.examId}/retry-transfer`)).status, 403);
  const r = await call(who.tech(S.orgId), "POST", `/v1/exams/${f.examId}/retry-transfer`); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.state, "ACQUIRED");
});

test("the catalog lists the centre's branches with their recorded licence evidence", async () => {
  await w.app.setBranchLicences(who.admin(S.orgId), S.branchId, { licenceNo: "FL-1", licenceValidUntil: "2027-06-30", reason: "on file" });
  const cat = (await call(who.admin(S.orgId), "GET", "/v1/catalog")).body;
  const b = cat.branches.find((x: any) => x.id === S.branchId); assert.ok(b); assert.equal(b.licence_no, "FL-1"); assert.equal(b.licence_valid_until, "2027-06-30"); assert.equal(b.radiation_licence_no, null);
});
