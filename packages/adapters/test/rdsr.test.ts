// R03 RDSR at the edge gateway: dose values read from a dose SR content tree by DCM codes (highest CTDIvol, accumulated DLP else the event sum, DAP in
// Gy.m2 converted to Gy.cm2, fluoro time), unknown units dropped, undefined-length sequences read; the bridge posts the values by accession, refuses the
// store on a server failure (the modality retries) and still archives on a refusal.
import test from "node:test";
import assert from "node:assert/strict";
import { buildSyntheticDoseSr, gatewayBridge, newUid, parseDoseReport, SOP } from "../src/index.ts";

const study = () => ({ studyInstanceUid: newUid(), accessionNumber: "ACC-DOSE-1", patientId: "PK-1", patientName: "SYN^THETIC", studyDateTime: "2027-01-10T08:00:00Z" });

test("CT: highest CTDIvol over events, the accumulated DLP total (else the sum of event DLPs)", () => {
  const s = study();
  const a = parseDoseReport(buildSyntheticDoseSr(s, { ct: { events: [{ ctdiVolMgy: 12.5, dlpMgyCm: 400 }, { ctdiVolMgy: 30.25, dlpMgyCm: 700 }], totalDlpMgyCm: 1100.5 } }).bytes)!;
  assert.deepEqual(a.values, { ctdiVolMgy: 30.25, dlpMgyCm: 1100.5 }); assert.equal(a.accessionNumber, "ACC-DOSE-1"); assert.equal(a.studyInstanceUid, s.studyInstanceUid); assert.equal(a.irradiationEvents, 2);
  assert.equal(parseDoseReport(buildSyntheticDoseSr(s, { ct: { events: [{ ctdiVolMgy: 10, dlpMgyCm: 200 }, { ctdiVolMgy: 11, dlpMgyCm: 250 }] } }).bytes)!.values.dlpMgyCm, 450);
});
test("fluoroscopy: DAP Gy.m2 converted to Gy.cm2, fluoro time in seconds; an SR with no dose values is not a dose report", () => {
  const r = parseDoseReport(buildSyntheticDoseSr(study(), { fluoro: { dapGyM2: 0.00123, seconds: 185 } }).bytes)!;
  assert.deepEqual(r.values, { dapGyCm2: 12.3, fluoroSeconds: 185 });
  assert.equal(parseDoseReport(buildSyntheticDoseSr(study(), {}).bytes), null);
});
test("undefined-length sequences and items (as real modalities write them) are read; a value in unknown units is left out", () => {
  // hand-written Part 10: Explicit VR LE, ContentSequence with undefined length, one undefined-length item holding a NUM CTDIvol in mGy and a DLP in "furlong"
  const el = (g: number, e: number, vr: string, val: Buffer) => { const long = ["SQ", "OB", "UT"].includes(vr); const h = Buffer.alloc(long ? 12 : 8); h.writeUInt16LE(g, 0); h.writeUInt16LE(e, 2); h.write(vr, 4, "latin1"); if (long) h.writeUInt32LE(val.length, 8); else h.writeUInt16LE(val.length, 6); return Buffer.concat([h, val]); };
  const txt = (s: string) => Buffer.from(s.length % 2 ? `${s} ` : s, "latin1");
  const sqU = (g: number, e: number, items: Buffer[]) => { const h = Buffer.alloc(12); h.writeUInt16LE(g, 0); h.writeUInt16LE(e, 2); h.write("SQ", 4, "latin1"); h.writeUInt32LE(0xffffffff, 8);
    const parts = items.map((b) => { const ih = Buffer.alloc(8); ih.writeUInt16LE(0xfffe, 0); ih.writeUInt16LE(0xe000, 2); ih.writeUInt32LE(0xffffffff, 4); const end = Buffer.alloc(8); end.writeUInt16LE(0xfffe, 0); end.writeUInt16LE(0xe00d, 2); return Buffer.concat([ih, b, end]); });
    const sd = Buffer.alloc(8); sd.writeUInt16LE(0xfffe, 0); sd.writeUInt16LE(0xe0dd, 2); return Buffer.concat([h, ...parts, sd]); };
  const code = (v: string, sch: string) => Buffer.concat([el(8, 0x100, "SH", txt(v)), el(8, 0x102, "SH", txt(sch))]);
  const numItem = (c: string, val: string, units: string) => Buffer.concat([el(0x40, 0xa040, "CS", txt("NUM")), sqU(0x40, 0xa043, [code(c, "DCM")]), sqU(0x40, 0xa300, [Buffer.concat([sqU(0x40, 0x08ea, [code(units, "UCUM")]), el(0x40, 0xa30a, "DS", txt(val))])])]);
  const data = Buffer.concat([el(8, 0x50, "SH", txt("ACC-U-1")), el(0x20, 0xd, "UI", txt("1.2.3.4")), sqU(0x40, 0xa730, [Buffer.concat([el(0x40, 0xa040, "CS", txt("CONTAINER")), sqU(0x40, 0xa730, [numItem("113830", "9.5", "mGy"), numItem("113838", "321", "furlong")])])])]);
  const meta = el(2, 0x10, "UI", txt("1.2.840.10008.1.2.1")); const grp = el(2, 0, "UL", (() => { const b = Buffer.alloc(4); b.writeUInt32LE(meta.length, 0); return b; })());
  const file = Buffer.concat([Buffer.alloc(128), Buffer.from("DICM"), grp, meta, data]);
  const r = parseDoseReport(file)!; assert.deepEqual(r.values, { ctdiVolMgy: 9.5 }, "DLP in unknown units is dropped, never guessed"); assert.equal(r.accessionNumber, "ACC-U-1");
});
test("bridge: dose posted by accession then archived; a server failure refuses the store (modality retries); a refusal still archives", async () => {
  const calls: { url: string; body?: any }[] = []; let status = 200; const archived: string[] = []; const logs: string[] = [];
  const fakeFetch = (async (url: string, init?: any) => { calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined }); if (url.endsWith("/listener-status")) return new Response(JSON.stringify({ enabled: true })); return new Response("{}", { status }); }) as typeof fetch;
  const hooks = await gatewayBridge({ apiBase: "http://api", token: "t", machineByAet: {}, forwardStore: async (i) => { archived.push(i.sopInstanceUid); return true; }, fetch: fakeFetch, log: (e) => logs.push(e) });
  const sr = buildSyntheticDoseSr(study(), { ct: { events: [{ ctdiVolMgy: 20, dlpMgyCm: 500 }] } });
  const store = () => hooks.store({ callingAet: "CT1", sopClassUid: SOP.XRAY_DOSE_SR, sopInstanceUid: sr.sopInstanceUid, part10: sr.bytes });
  assert.equal(await store(), true); const post = calls.find((c) => c.url.endsWith("/v1/gateway/dose"))!; assert.deepEqual({ a: post.body.accessionNumber, c: post.body.ctdiVolMgy, d: post.body.dlpMgyCm }, { a: "ACC-DOSE-1", c: 20, d: 500 }); assert.equal(archived.length, 1);
  status = 503; assert.equal(await store(), false, "server failure: refused so the modality retries"); assert.equal(archived.length, 1);
  status = 404; assert.equal(await store(), true, "refused by the API: still archived"); assert.deepEqual(logs, ["dose_report_refused"]);
  assert.ok(!JSON.stringify(logs).includes("ACC-DOSE-1"));
});
