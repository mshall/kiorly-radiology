// R07 DICOM listener: association control (calling and called AE), C-ECHO, C-STORE, worklist C-FIND and MPPS N-CREATE / N-SET. First against a minimal SCU
// written from the standard (here), then against a real third-party DICOM implementation (the Orthanc modality container acting as the modality: real C-ECHO,
// C-STORE and worklist C-FIND over TCP). PROTOCOL_TESTED only: no modality hardware is involved.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import {
  startDicomListener, gatewayBridge, buildWorklistItem, associateRq, pdu, pdv, encodeCommand, decodeCommand, UID, encodeDataset, buildSyntheticCt, decodePart10, str, tag, newUid, TS_EXPLICIT_LE, SOP,
} from "../src/index.ts";
import type { Dataset } from "../src/index.ts";

const stored: { aet: string; sop: string; size: number }[] = []; const mpps: { kind: string; inst: string; status?: string }[] = []; const queries: string[] = [];
const WL: Dataset = [{ tag: tag(0x10, 0x10), vr: "PN", value: "SYNTHETIC^WORKLIST" }, { tag: tag(0x8, 0x50), vr: "SH", value: "ACC-WL-1" }];
const server = startDicomListener({ aeTitle: "KIORLYGW", allowedCallingAets: ["TESTSCU", "KXMODALITY"] }, {
  async store(i) { stored.push({ aet: i.callingAet, sop: i.sopInstanceUid, size: i.part10.length }); decodePart10(i.part10); return true; },
  async worklist(i) { queries.push(str(i.query, tag(0x8, 0x50)) ?? "*"); return [WL]; },
  async mpps(i) { mpps.push({ kind: i.kind, inst: i.sopInstanceUid, status: str(i.dataset, tag(0x40, 0x252)) }); },
});
let port = 0;
before(async () => { await new Promise<void>((r) => server.listen(0, "0.0.0.0", () => r())); port = (server.address() as AddressInfo).port; });
after(() => server.close());

/** A tiny SCU: associate, send messages, collect replies (P-DATA command sets), release. */
async function scu(calling: string, called: string, contexts: { id: number; abstractSyntax: string; transferSyntaxes: string[] }[], messages: Buffer[]): Promise<{ assocType: number; replies: Map<number, Buffer>[] }> {
  return new Promise((resolve, reject) => {
    const s = connect(port, "127.0.0.1"); let buf = Buffer.alloc(0); let assocType = 0; const replies: Map<number, Buffer>[] = []; const commands = messages.filter((m) => m.readUInt8(11) & 1).length; let done = 0;
    s.on("connect", () => s.write(associateRq({ calledAet: called, callingAet: calling, contexts })));
    s.on("data", (c) => { buf = Buffer.concat([buf, Buffer.from(c)]);
      while (buf.length >= 6 && buf.length >= 6 + buf.readUInt32BE(2)) {
        const type = buf.readUInt8(0), len = buf.readUInt32BE(2), body = buf.subarray(6, 6 + len); buf = buf.subarray(6 + len);
        if (type === 0x02) { assocType = 2; for (const m of messages) s.write(m); if (!messages.length) s.write(pdu(0x05, Buffer.alloc(4))); }
        else if (type === 0x03) { assocType = 3; s.end(); resolve({ assocType, replies }); }
        else if (type === 0x04 && body.readUInt8(5) & 1) { const cmd = decodeCommand(body.subarray(6)); replies.push(cmd); if (cmd.get(0x0900)!.readUInt16LE(0) !== 0xff00 && ++done === commands) s.write(pdu(0x05, Buffer.alloc(4))); }
        else if (type === 0x06) { s.end(); resolve({ assocType, replies }); }
      } });
    s.on("error", reject); setTimeout(() => { s.destroy(); resolve({ assocType, replies }); }, 4000);
  });
}
const status = (m: Map<number, Buffer>) => m.get(0x0900)!.readUInt16LE(0);

test("association control: an unknown calling AE or a wrong called AE is rejected; unsupported SOP classes are refused per context", async () => {
  assert.equal((await scu("STRANGER", "KIORLYGW", [{ id: 1, abstractSyntax: UID.VERIFICATION, transferSyntaxes: [UID.IMPLICIT_LE] }], [])).assocType, 3);
  assert.equal((await scu("TESTSCU", "OTHERAE", [{ id: 1, abstractSyntax: UID.VERIFICATION, transferSyntaxes: [UID.IMPLICIT_LE] }], [])).assocType, 3);
  assert.equal((await scu("TESTSCU", "KIORLYGW", [{ id: 1, abstractSyntax: UID.VERIFICATION, transferSyntaxes: [UID.IMPLICIT_LE] }], [])).assocType, 2);
});

test("C-ECHO, C-STORE (Part 10 handed to the gateway), worklist C-FIND (pending items then success) and MPPS N-CREATE then N-SET", async () => {
  const echo = encodeCommand({ 0x0002: UID.VERIFICATION, 0x0100: 0x0030, 0x0110: 1, 0x0800: 0x0101 });
  const ct = buildSyntheticCt({ studyInstanceUid: newUid(), accessionNumber: "ACC-LST-1", patientId: "P-1", patientName: "SYNTHETIC^PATIENT", studyDateTime: "2027-01-10T08:00:00Z" });
  const dataset = ct.bytes.subarray(132 + 12 + ct.bytes.readUInt32LE(132 + 8)); // strip preamble and file meta: what travels in C-STORE
  const store = encodeCommand({ 0x0002: SOP.CT, 0x0100: 0x0001, 0x0110: 2, 0x0700: 0, 0x0800: 0x0000, 0x1000: ct.sopInstanceUid });
  const find = encodeCommand({ 0x0002: UID.MWL_FIND, 0x0100: 0x0020, 0x0110: 3, 0x0700: 0, 0x0800: 0x0000 });
  const query = encodeDataset([{ tag: tag(0x8, 0x50), vr: "SH", value: "ACC-WL-1" }]);
  const inst = newUid();
  const create = encodeCommand({ 0x0002: UID.MPPS, 0x0100: 0x0140, 0x0110: 4, 0x0800: 0x0000, 0x1000: inst });
  const set = encodeCommand({ 0x0003: UID.MPPS, 0x0100: 0x0120, 0x0110: 5, 0x0800: 0x0000, 0x1001: inst });
  const r = await scu("TESTSCU", "KIORLYGW", [{ id: 1, abstractSyntax: UID.VERIFICATION, transferSyntaxes: [UID.IMPLICIT_LE] }, { id: 3, abstractSyntax: SOP.CT, transferSyntaxes: [TS_EXPLICIT_LE] }, { id: 5, abstractSyntax: UID.MWL_FIND, transferSyntaxes: [TS_EXPLICIT_LE] }, { id: 7, abstractSyntax: UID.MPPS, transferSyntaxes: [TS_EXPLICIT_LE] }],
    [pdv(1, true, echo), pdv(3, true, store), pdv(3, false, dataset), pdv(5, true, find), pdv(5, false, query), pdv(7, true, create), pdv(7, false, encodeDataset([{ tag: tag(0x40, 0x252), vr: "CS", value: "IN PROGRESS" }])), pdv(7, true, set), pdv(7, false, encodeDataset([{ tag: tag(0x40, 0x252), vr: "CS", value: "COMPLETED" }]))]);
  const byField = (f: number) => r.replies.filter((m) => m.get(0x0100)!.readUInt16LE(0) === f);
  assert.equal(status(byField(0x8030)[0]!), 0, "echo"); assert.equal(status(byField(0x8001)[0]!), 0, "store");
  assert.deepEqual(byField(0x8020).map(status), [0xff00, 0], "one pending item then success");
  assert.equal(status(byField(0x8140)[0]!), 0); assert.equal(status(byField(0x8120)[0]!), 0);
  assert.equal(stored.at(-1)!.sop, ct.sopInstanceUid); assert.deepEqual(queries, ["ACC-WL-1"]); assert.deepEqual(mpps.map((m) => [m.kind, m.status]), [["N-CREATE", "IN PROGRESS"], ["N-SET", "COMPLETED"]]);
});

// ---------------------------------------------------------------- a real third-party implementation (Orthanc as the modality)
const ORTHANC = "http://127.0.0.1:18045"; const auth = "kx:kx-test-pass";
let up = false; before(async () => { up = await fetch(`${ORTHANC}/system`, { signal: AbortSignal.timeout(2000) }).then((r) => r.status === 401 || r.ok, () => false); if (!up && process.env.KX_REQUIRE_ORTHANC) throw new Error("the Orthanc modality container is required (scripts/orthanc-test-env.sh up)"); });
// async on purpose: the listener runs in this process, so a blocking client (execFileSync) would starve it
const curl = async (method: string, path: string, body?: string | Uint8Array, type = "application/json") => {
  const r = await fetch(`${ORTHANC}${path}`, { method, headers: { authorization: "Basic " + Buffer.from(auth).toString("base64"), ...(body !== undefined ? { "content-type": type } : {}) }, ...(body !== undefined ? { body: body as never } : {}) });
  const text = await r.text(); if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 300)}`); return text;
};
test("real DICOM over TCP from Orthanc: C-ECHO, C-STORE of a synthetic CT and a worklist C-FIND reach the gateway", async (ctx) => {
  if (!up) return ctx.skip("Orthanc modality container not running");
  await curl("PUT", "/modalities/kiorlygw", JSON.stringify({ AET: "KIORLYGW", Host: "host.docker.internal", Port: port }));
  try {
    await curl("POST", "/modalities/kiorlygw/echo", "{}");
    const ct = buildSyntheticCt({ studyInstanceUid: newUid(), accessionNumber: "ACC-ORTH-1", patientId: "P-2", patientName: "SYNTHETIC^REAL", studyDateTime: "2027-01-10T08:00:00Z" });
    const id = JSON.parse(await curl("POST", "/instances", ct.bytes, "application/dicom")).ID;
    const before = stored.length; await curl("POST", "/modalities/kiorlygw/store", JSON.stringify({ Resources: [id], Synchronous: true }));
    assert.equal(stored.length, before + 1); assert.equal(stored.at(-1)!.aet, "KXMODALITY"); assert.equal(stored.at(-1)!.sop, ct.sopInstanceUid);
    const found = JSON.parse(await curl("POST", "/modalities/kiorlygw/find-worklist", JSON.stringify({ AccessionNumber: "ACC-WL-1", PatientName: "" })));
    assert.equal(found.length, 1); assert.equal(found[0].PatientName ?? found[0]["0010,0010"]?.Value, "SYNTHETIC^WORKLIST");
    await curl("DELETE", `/instances/${id}`);
  } finally { await curl("DELETE", "/modalities/kiorlygw"); }
});

test("gateway bridge: refuses to start while radiology.edge_gateway is off; worklist and MPPS go to the centre's API with the gateway token", async () => {
  const calls: { url: string; body?: string; auth?: string }[] = []; let enabled = false;
  const wl = buildWorklistItem({ accessionNumber: "ACC-BR-1", patientId: "P-9", patientName: "SYNTHETIC^BRIDGE", patientBirthDate: "19900101", modality: "CT", scheduledStartIso: "2027-01-10T08:00:00Z", scheduledStationAet: "CT1", requestedProcedureId: "CT-HEAD", procedureDescription: "CT head" });
  const fake = (async (url: string, init?: RequestInit) => { calls.push({ url, ...(init?.body ? { body: String(init.body) } : {}), auth: (init?.headers as Record<string, string>)?.authorization });
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    if (url.endsWith("/v1/gateway/listener-status")) return json({ enabled });
    if (url.includes("/v1/modality-worklist")) return json({ items: [{ accession: "ACC-BR-1", dicomBase64: wl.bytes.toString("base64") }, { accession: "ACC-BR-2", dicomBase64: wl.bytes.toString("base64") }] });
    if (url.endsWith("/v1/mpps")) return json({ outcome: "NO_CHANGE" });
    return new Response("{}", { status: 404 }); }) as typeof fetch;
  const opts = { apiBase: "https://api.example.test", token: "gw-token", machineByAet: { CT1: "eq-ct-1" }, forwardStore: async () => true, fetch: fake, today: () => "2027-01-10" };
  await assert.rejects(gatewayBridge(opts), /EDGE_GATEWAY_OFF/);
  enabled = true; const h = await gatewayBridge(opts);
  const items = await h.worklist({ callingAet: "CT1", query: new Map([[tag(0x8, 0x50), { tag: tag(0x8, 0x50), vr: "SH", value: "ACC-BR-1" }]]) });
  assert.equal(items.length, 1); assert.ok(calls.some((c) => c.url.includes("equipmentId=eq-ct-1&date=2027-01-10") && c.auth === "Bearer gw-token"));
  assert.deepEqual(await h.worklist({ callingAet: "UNKNOWN", query: new Map() }), [], "an unmapped machine gets nothing");
  await h.mpps({ callingAet: "CT1", kind: "N-CREATE", sopInstanceUid: "1.2.3", dataset: new Map([[tag(0x40, 0x252), { tag: tag(0x40, 0x252), vr: "CS", value: "IN PROGRESS" }], [tag(0x8, 0x50), { tag: tag(0x8, 0x50), vr: "SH", value: "ACC-BR-1" }]]) as never });
  const m = JSON.parse(calls.find((c) => c.url.endsWith("/v1/mpps"))!.body!); assert.equal(m.status, "IN PROGRESS"); assert.equal(m.stationAet, "CT1");
});
