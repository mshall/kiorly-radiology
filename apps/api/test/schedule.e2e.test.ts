import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildSite, createWorld, who, slot } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

let w: World; let srv: Server; let base: string; let S: Site; let S2: Site;
before(async () => {
  w = await createWorld(); srv = buildServer(w.app, w.tokens);
  await new Promise<void>((r) => srv.listen(0, r)); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  S = await buildSite(w, { structure: "INTEGRATED_DEPARTMENT", connected: true, label: "sched" });
  S2 = await buildSite(w, { structure: "INTEGRATED_DEPARTMENT", connected: true, label: "sched-other" });
});
after(async () => { await new Promise((r) => srv.close(r)); await w.close(); });
const call = async (token: string | null, path: string) => { const res = await fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }); return { status: res.status, body: (await res.json()) as any }; };
const tok = (p: ReturnType<typeof who.reception>) => w.tokens.sign(p, 600);

test("day schedule: lists the day's booked slots in order with no patient details, other days and other organisations are not shown", async () => {
  for (const x of [S, S2]) await w.app.setConfig(who.kiorly(x.orgId), "walk_in_modalities", ["US"], "country policy (synthetic)");
  const mk = (t: { start: string; end: string }, patientKey = S.patientKey) => w.app.createBooking(who.reception(S.orgId), { serviceId: S.usService, patientKey, equipmentId: S.us, ...t, bookingId: `sched-${t.start}` });
  await mk(slot("10")); await mk(slot("08"));
  const rc = tok(who.reception(S.orgId));
  const day = await call(rc, "/v1/schedule?date=2027-01-11");
  assert.equal(day.status, 200); assert.equal(day.body.length, 2);
  assert.ok(Date.parse(day.body[0].starts_at) < Date.parse(day.body[1].starts_at), "ordered by start");
  assert.equal(day.body[0].modality, "US");
  assert.ok(!JSON.stringify(day.body).includes(S.patientKey), "no patient identifier on the schedule");
  assert.equal((await call(rc, "/v1/schedule?date=2027-01-12")).body.length, 0);
  assert.equal((await call(tok(who.reception(S2.orgId)), "/v1/schedule?date=2027-01-11")).body.length, 0, "tenant isolation");
});

test("day schedule: bad date is 400, no token is 401", async () => {
  const rc = tok(who.reception(S.orgId));
  for (const bad of ["", "tomorrow", "2027-13-40", "2027-1-1"]) assert.equal((await call(rc, `/v1/schedule?date=${bad}`)).status, 400, bad);
  assert.equal((await call(null, "/v1/schedule?date=2027-01-11")).status, 401);
});
