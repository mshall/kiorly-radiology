import { REFERENCE_FEED_CONTRACT } from "../src/contract-wire.ts";
// E20 feed: the LOINC/RSNA Radiology Playbook from the Kiorly reference catalogue (contracts 1.70.0 RAD_LOINC_PLAYBOOK). Signed pages only, the whole
// snapshot in one transaction (a bad page keeps the previous version), "being licensed" while the platform publishes nothing, searchable as LOINC.
// Synthetic TEST_FIXTURE rows only (no licensed content in this repository).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { signReferenceFeedPage } from "@kiorly/contracts";
import type { ReferenceFeedItem, ReferenceFeedPage } from "@kiorly/contracts";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

const SECRET = "s".repeat(40);
const feed = { pages: [] as ReferenceFeedPage[][], tamper: false, calls: 0 };
let current = 0;
const item = (n: number, seq: number, status: "ACTIVE" | "WITHDRAWN" = "ACTIVE", version = 1): ReferenceFeedItem => ({
  itemKey: `TEST-${n}`, version, status, code: `9999${n}-0`, nameEn: n === 1 ? "Synthetic CT head without contrast" : "Synthetic MR knee", nameAr: n === 1 ? "أشعة مقطعية تجريبية على الرأس" : "رنين تجريبي على الركبة",
  snapshotSeq: seq, effectiveFrom: "2026-12-01T00:00:00.000Z", source: { name: "test fixture", asOf: "2026-12-01", licenceCode: "TEST_FIXTURE", sourceVersion: "t1" },
  payload: { loincNum: `9999${n}-0`, longCommonName: n === 1 ? "Synthetic CT head" : "Synthetic MR knee", rpid: `RPID${n}`, modality: n === 1 ? "CT" : "MR", anatomicRegion: n === 1 ? "Head" : "Lower extremity" },
});
const page = (since: number, seq: number, items: ReferenceFeedItem[], nextAfter: string | null): ReferenceFeedPage => signReferenceFeedPage(SECRET, {
  contract: REFERENCE_FEED_CONTRACT, kind: "RAD_LOINC_PLAYBOOK", since, snapshotSeq: seq, items, nextAfter, generatedAt: "2026-12-04T00:00:00.000Z",
  catalogue: { kind: "RAD_LOINC_PLAYBOOK", name: "Radiology Playbook (test)", nameAr: null, licenceCode: seq ? "TEST_FIXTURE" : null, attributionText: "test fixture", exportAllowed: false, snapshotSeq: seq, asOf: null, sourceName: null, sourceVersion: seq ? "t1" : null, itemCount: items.length },
});
const fetchImpl = (async (url: URL) => {
  feed.calls++;
  const after = url.searchParams.get("after"); const pages = feed.pages[current]!; const p = after ? pages.find((x) => (x.items[0]?.itemKey ?? "") > after)! : pages[0]!;
  const body = feed.tamper ? { ...p, items: p.items.map((i) => ({ ...i, nameEn: "tampered" })) } : p;
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}) as unknown as typeof fetch;

let w: World; let S: Site;
before(async () => {
  w = await createWorld(() => ({ referenceFeed: { baseUrl: "https://kx.test/api/v1/reference/v1", key: "radiology-feed", secret: SECRET, scheme: "client" }, referenceFetch: fetchImpl }));
  S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ref" });
});
after(async () => { await w?.close(); });

test("empty platform list: BEING_LICENSED, nothing invented; only a Kiorly administrator starts a manual sync", async () => {
  feed.pages = [[page(0, 0, [], null)]]; current = 0;
  await rejectsCode(w.app.playbookSync(who.admin(S.orgId)), "FORBIDDEN");
  assert.equal((await w.app.playbookSync(who.kiorly(S.orgId))).status, "unchanged");
  const st = await w.app.playbookStatus(who.reception(S.orgId)); assert.equal(st.status, "BEING_LICENSED"); assert.equal(st.itemCount, 0);
  assert.deepEqual((await w.app.searchCodes(who.reception(S.orgId), { text: "head", system: "loinc" })).results, []);
});

test("signed snapshot over two pages: applied in one go and searchable by code, English and Arabic; a tampered page keeps the previous version", async () => {
  feed.pages.push([page(0, 3, [item(1, 3)], "TEST-1"), page(0, 3, [item(2, 3)], null)]); current = 1;
  const r = await w.app.referenceSyncTick(); assert.equal(r.status, "updated"); assert.equal(r.fetched, 2); assert.equal(r.snapshotSeq, 3);
  const st = await w.app.playbookStatus(who.reception(S.orgId)); assert.equal(st.status, "AVAILABLE"); assert.equal(st.itemCount, 2);
  const byCode = await w.app.searchCodes(who.reception(S.orgId), { text: "99991-0" }); assert.equal(byCode.results.find((x: any) => x.system === "LOINC")?.code, "99991-0");
  const en = await w.app.searchCodes(who.reception(S.orgId), { text: "knee", system: "loinc" }); assert.deepEqual(en.results.map((x: any) => x.code), ["99992-0"]);
  const ar = await w.app.searchCodes(who.reception(S.orgId), { text: "الركبة", lang: "ar", system: "loinc" }); assert.equal(ar.results[0]?.display, "رنين تجريبي على الركبة");
  // a later snapshot withdraws item 1, but its page arrives tampered: rejected, previous version kept
  feed.pages.push([page(3, 4, [item(1, 4, "WITHDRAWN", 2)], null)]); current = 2; feed.tamper = true;
  const bad = await w.app.referenceSyncTick(); assert.equal(bad.status, "failed"); assert.match(bad.error ?? "", /signature/);
  assert.equal((await w.app.playbookStatus(who.reception(S.orgId))).itemCount, 2); assert.equal((await w.app.playbookStatus(who.reception(S.orgId))).lastStatus, "FAILED");
  feed.tamper = false;
  assert.equal((await w.app.referenceSyncTick()).status, "updated");
  assert.equal((await w.app.playbookStatus(who.reception(S.orgId))).itemCount, 1);
  assert.deepEqual((await w.app.searchCodes(who.reception(S.orgId), { text: "head", system: "loinc" })).results, [], "withdrawn items are not offered");
});
