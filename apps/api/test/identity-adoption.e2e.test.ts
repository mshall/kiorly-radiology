import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { dryRunMapping } from "@kiorly/contracts";
import { radiologyIdentityRecords } from "../src/identity-adoption.ts";
import { createWorld } from "./helpers.ts";
import type { World } from "./helpers.ts";

let w: World;
before(async () => {
  w = await createWorld();
  await w.db.system(async (c) => {
    for (const o of ["org-a", "org-b"]) await c.query("insert into organizations(id,name,structure,org_code) values($1,'Synthetic','INDEPENDENT_ORGANIZATION',$2)", [o, o === "org-a" ? "AAA" : "BBB"]);
    await c.query("insert into branches(id,org_id,name,licence_no,licence_valid_until) values('br-1','org-a','Main','L-1','2028-01-02')");
    await c.query("insert into staff_links(org_id,id,role,display_name,passport_sub,status,invited_by) values('org-a','s1','RADIOLOGIST','A','sub-1','ACTIVE','x'),('org-a','s2','RECEPTIONIST','B',null,'ACTIVE','x'),('org-b','s3','RADIOLOGIST','C',null,'REVOKED','x')");
    await c.query("insert into staff_credentials(org_id,id,staff_ref,kind,issuer,number,created_by) values('org-a','c1','sub-1','PROFESSIONAL_LICENCE','ISSUER','N-1','x')");
  });
});
after(async () => { await w?.close(); });

test("records come from each organisation's own rows, and the report stands alone", async () => {
  const r = await radiologyIdentityRecords(w.db, "kx");
  assert.deepEqual(r.map((x) => [x.localOrgId, x.kind, x.localId]), [["org-a", "ORGANIZATION", "org-a"], ["org-a", "BRANCH", "br-1"], ["org-a", "PRACTITIONER", "s1"], ["org-b", "ORGANIZATION", "org-b"]]);
  assert.equal(r[1]!.licences[0]!.validTo, "2028-01-02");
  assert.deepEqual(r[2]!.licences, [{ authority: "ISSUER", number: "N-1" }]);
  assert.deepEqual(r[2]!.account, { issuer: "kx", subject: "sub-1" });
  assert.ok((await dryRunMapping(r)).proposals.every((p) => p.state === "UNMAPPED"));
  assert.deepEqual((await radiologyIdentityRecords(w.db, undefined, "org-b")).map((x) => x.localId), ["org-b"]);
});
