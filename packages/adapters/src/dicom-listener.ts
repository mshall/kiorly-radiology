import { DOSE_SR_CLASSES, parseDoseReport } from "./rdsr.ts";
import { createServer, type Server, type Socket } from "node:net";
import { decodeDataset, encodeDataset, encodePart10, TS_EXPLICIT_LE } from "./dicom.ts";
import type { Dataset, DecodedDataset } from "./dicom.ts";
import { mppsFromDataset } from "./mwl-mpps.ts";

/**
 * R07 DICOM listener for the edge gateway (DICOM PS3.8 upper layer, PS3.7 DIMSE): modalities associate with the centre's gateway and send C-ECHO, C-STORE,
 * modality worklist C-FIND and MPPS N-CREATE / N-SET over TCP. The listener only speaks the protocol; what happens to an image, a worklist query or a
 * performed-step message is the gateway's callback (store-and-forward through the encrypted queue). Security: the calling AE title must be on the allow-list
 * and the called AE title must be the gateway's own (association rejected otherwise); one association at a time per socket, size-capped PDUs, idle timeout.
 * Data sets are accepted in Explicit VR Little Endian only (every modality proposes it); command sets are Implicit VR Little Endian as the standard says.
 * Status: PROTOCOL_TESTED against a real third-party DICOM implementation (Orthanc) in the test suite; it is NOT hardware-validated with any modality, and the
 * Radiology flag radiology.edge_gateway stays OFF (launch-locked) until a modality validation record exists (E-3).
 */
export const UID = {
  VERIFICATION: "1.2.840.10008.1.1", APP_CONTEXT: "1.2.840.10008.3.1.1.1", IMPLICIT_LE: "1.2.840.10008.1.2",
  MWL_FIND: "1.2.840.10008.5.1.4.31", MPPS: "1.2.840.10008.3.1.2.3.3",
} as const;
const STORAGE_PREFIX = "1.2.840.10008.5.1.4.1.1."; // every Storage SOP class
export interface ListenerHooks {
  /** A received instance as a Part 10 file; return true when it was accepted (queued), false to answer "out of resources". */
  store(i: { callingAet: string; sopClassUid: string; sopInstanceUid: string; part10: Buffer }): Promise<boolean>;
  /** Worklist query -> matching items (each a data set, or its Explicit VR LE bytes). */
  worklist(i: { callingAet: string; query: DecodedDataset }): Promise<(Dataset | Buffer)[]>;
  /** MPPS N-CREATE (status IN PROGRESS) and N-SET (COMPLETED / DISCONTINUED). */
  mpps(i: { callingAet: string; kind: "N-CREATE" | "N-SET"; sopInstanceUid: string; dataset: DecodedDataset }): Promise<void>;
}
export interface ListenerOptions { aeTitle: string; allowedCallingAets: readonly string[]; maxPduBytes?: number; idleMs?: number; log?: (event: string, f: Record<string, unknown>) => void }

// ---------------------------------------------------------------- PDU and DIMSE codecs
const pad16 = (s: string) => Buffer.from(s.padEnd(16, " ").slice(0, 16), "ascii");
const item = (type: number, body: Buffer) => { const h = Buffer.alloc(4); h.writeUInt8(type, 0); h.writeUInt16BE(body.length, 2); return Buffer.concat([h, body]); };
const uidItem = (type: number, uid: string) => item(type, Buffer.from(uid, "ascii"));
export const pdu = (type: number, body: Buffer) => { const h = Buffer.alloc(6); h.writeUInt8(type, 0); h.writeUInt32BE(body.length, 2); return Buffer.concat([h, body]); };

interface PresentationContext { id: number; abstractSyntax: string; transferSyntaxes: string[] }
export interface AssociateRq { calledAet: string; callingAet: string; contexts: PresentationContext[]; maxPdu: number }
export function parseAssociateRq(b: Buffer): AssociateRq {
  const calledAet = b.toString("ascii", 4, 20).trim(), callingAet = b.toString("ascii", 20, 36).trim();
  const contexts: PresentationContext[] = []; let maxPdu = 16384; let p = 68;
  while (p + 4 <= b.length) {
    const t = b.readUInt8(p), len = b.readUInt16BE(p + 2), body = b.subarray(p + 4, p + 4 + len);
    if (t === 0x20) { const ctx: PresentationContext = { id: body.readUInt8(0), abstractSyntax: "", transferSyntaxes: [] }; let q = 4;
      while (q + 4 <= body.length) { const st = body.readUInt8(q), sl = body.readUInt16BE(q + 2), v = body.toString("ascii", q + 4, q + 4 + sl).replace(/\0+$/, ""); if (st === 0x30) ctx.abstractSyntax = v; else if (st === 0x40) ctx.transferSyntaxes.push(v); q += 4 + sl; }
      contexts.push(ctx); }
    if (t === 0x50) { let q = 0; while (q + 4 <= body.length) { const st = body.readUInt8(q), sl = body.readUInt16BE(q + 2); if (st === 0x51) maxPdu = body.readUInt32BE(q + 4); q += 4 + sl; } }
    p += 4 + len;
  }
  return { calledAet, callingAet, contexts, maxPdu };
}
export function associateRq(o: { calledAet: string; callingAet: string; contexts: PresentationContext[] }): Buffer {
  const head = Buffer.alloc(68); head.writeUInt16BE(1, 0); pad16(o.calledAet).copy(head, 4); pad16(o.callingAet).copy(head, 20);
  const ctx = o.contexts.map((c) => item(0x20, Buffer.concat([Buffer.from([c.id, 0, 0, 0]), uidItem(0x30, c.abstractSyntax), ...c.transferSyntaxes.map((t) => uidItem(0x40, t))])));
  const maxLen = Buffer.alloc(4); maxLen.writeUInt32BE(16384);
  return pdu(0x01, Buffer.concat([head, uidItem(0x10, UID.APP_CONTEXT), ...ctx, item(0x50, Buffer.concat([item(0x51, maxLen), uidItem(0x52, "2.25.1"), item(0x55, Buffer.from("KIORLY_GW"))]))]));
}
function associateAc(rq: AssociateRq, results: { id: number; result: number; ts: string }[], maxPdu: number): Buffer {
  const head = Buffer.alloc(68); head.writeUInt16BE(1, 0); pad16(rq.calledAet).copy(head, 4); pad16(rq.callingAet).copy(head, 20);
  const ctx = results.map((r) => item(0x21, Buffer.concat([Buffer.from([r.id, 0, r.result, 0]), uidItem(0x40, r.ts)])));
  const max = Buffer.alloc(4); max.writeUInt32BE(maxPdu);
  return pdu(0x02, Buffer.concat([head, uidItem(0x10, UID.APP_CONTEXT), ...ctx, item(0x50, Buffer.concat([item(0x51, max), uidItem(0x52, "2.25.1"), item(0x55, Buffer.from("KIORLY_GW"))]))]));
}

/** DIMSE command set: Implicit VR Little Endian, group 0000 with its group length. */
type Cmd = Map<number, Buffer>;
const US = new Set([0x0100, 0x0110, 0x0120, 0x0700, 0x0800, 0x0900]);
export function encodeCommand(fields: Record<number, string | number>): Buffer {
  const els = Object.entries(fields).map(([k, v]) => [Number(k), v] as const).sort((a, b) => a[0] - b[0]).map(([el, v]) => {
    let val: Buffer; if (US.has(el)) { val = Buffer.alloc(2); val.writeUInt16LE(Number(v)); } else { val = Buffer.from(String(v), "ascii"); if (val.length % 2) val = Buffer.concat([val, Buffer.from([0])]); }
    const h = Buffer.alloc(8); h.writeUInt16LE(0, 0); h.writeUInt16LE(el, 2); h.writeUInt32LE(val.length, 4); return Buffer.concat([h, val]);
  });
  const body = Buffer.concat(els); const gl = Buffer.alloc(12); gl.writeUInt16LE(0, 0); gl.writeUInt16LE(0, 2); gl.writeUInt32LE(4, 4); gl.writeUInt32LE(body.length, 8);
  return Buffer.concat([gl, body]);
}
export function decodeCommand(b: Buffer): Cmd { const m: Cmd = new Map(); let p = 0; while (p + 8 <= b.length) { const el = b.readUInt16LE(p + 2), len = b.readUInt32LE(p + 4); m.set(el, b.subarray(p + 8, p + 8 + len)); p += 8 + len; } return m; }
const cs = (c: Cmd, el: number) => c.get(el)?.toString("ascii").replace(/[\0 ]+$/, "") ?? "";
const cu = (c: Cmd, el: number) => c.get(el)?.readUInt16LE(0) ?? 0;
/** One P-DATA-TF with a single PDV: command (bit 0) and last (bit 1) flags. */
export const pdv = (ctxId: number, command: boolean, data: Buffer) => { const h = Buffer.alloc(6); h.writeUInt32BE(data.length + 2, 0); h.writeUInt8(ctxId, 4); h.writeUInt8((command ? 1 : 0) | 2, 5); return pdu(0x04, Buffer.concat([h, data])); };

// ---------------------------------------------------------------- association handling
export function startDicomListener(opts: ListenerOptions, hooks: ListenerHooks): Server {
  const maxPdu = opts.maxPduBytes ?? 64 * 1024 * 1024; const allowed = new Set(opts.allowedCallingAets.map((a) => a.trim()));
  const log = opts.log ?? (() => undefined);
  return createServer((sock: Socket) => {
    let buf = Buffer.alloc(0); let rq: AssociateRq | null = null; const accepted = new Map<number, { abstract: string; ts: string }>();
    const pending = new Map<number, { cmd: Buffer[]; data: Buffer[] }>(); let busy: Promise<unknown> = Promise.resolve();
    sock.setTimeout(opts.idleMs ?? 60_000, () => sock.destroy());
    const send = (b: Buffer) => { if (!sock.destroyed) sock.write(b); };
    const reply = (ctxId: number, cmd: Record<number, string | number>, data?: Buffer) => { send(pdv(ctxId, true, encodeCommand(cmd))); if (data) send(pdv(ctxId, false, data)); };
    async function onMessage(ctxId: number, cmdBuf: Buffer, data: Buffer | null) {
      const c = decodeCommand(cmdBuf); const field = cu(c, 0x0100); const msgId = cu(c, 0x0110); const ctx = accepted.get(ctxId); const calling = rq!.callingAet;
      if (field === 0x0030) return reply(ctxId, { 0x0002: UID.VERIFICATION, 0x0100: 0x8030, 0x0120: msgId, 0x0800: 0x0101, 0x0900: 0 });
      if (field === 0x0001 && data) { // C-STORE
        const sopClass = cs(c, 0x0002), sopInst = cs(c, 0x1000);
        let ok = false; try { ok = await hooks.store({ callingAet: calling, sopClassUid: sopClass, sopInstanceUid: sopInst, part10: wrapPart10(data, sopClass, sopInst) }); } catch { ok = false; }
        log("dicom_store", { callingAet: calling, ok });
        return reply(ctxId, { 0x0002: sopClass, 0x0100: 0x8001, 0x0120: msgId, 0x0800: 0x0101, 0x0900: ok ? 0 : 0xa700, 0x1000: sopInst });
      }
      if (field === 0x0020 && data) { // C-FIND (modality worklist)
        let items: (Dataset | Buffer)[] = []; let status = 0;
        try { items = await hooks.worklist({ callingAet: calling, query: decodeDataset(data) }); } catch { status = 0xc000; }
        for (const it of items) reply(ctxId, { 0x0002: ctx!.abstract, 0x0100: 0x8020, 0x0120: msgId, 0x0800: 0x0000, 0x0900: 0xff00 }, Buffer.isBuffer(it) ? it : encodeDataset(it));
        return reply(ctxId, { 0x0002: ctx!.abstract, 0x0100: 0x8020, 0x0120: msgId, 0x0800: 0x0101, 0x0900: status });
      }
      if ((field === 0x0140 || field === 0x0120) && data) { // N-CREATE / N-SET (MPPS)
        const inst = field === 0x0140 ? cs(c, 0x1000) : cs(c, 0x1001); let status = 0;
        try { await hooks.mpps({ callingAet: calling, kind: field === 0x0140 ? "N-CREATE" : "N-SET", sopInstanceUid: inst, dataset: decodeDataset(data) }); } catch { status = 0x0110; }
        return reply(ctxId, { 0x0002: UID.MPPS, 0x0100: field === 0x0140 ? 0x8140 : 0x8120, 0x0120: msgId, 0x0800: 0x0101, 0x0900: status, 0x1000: inst });
      }
      log("dicom_unsupported", { field }); return reply(ctxId, { 0x0100: field | 0x8000, 0x0120: msgId, 0x0800: 0x0101, 0x0900: 0x0211 });
    }
    function onPdu(type: number, body: Buffer) {
      if (type === 0x01) {
        rq = parseAssociateRq(body);
        if (!allowed.has(rq.callingAet)) { log("dicom_rejected", { callingAet: rq.callingAet, reason: "CALLING_AE" }); send(pdu(0x03, Buffer.from([0, 1, 1, 3]))); return sock.end(); }
        if (rq.calledAet !== opts.aeTitle) { log("dicom_rejected", { calledAet: rq.calledAet, reason: "CALLED_AE" }); send(pdu(0x03, Buffer.from([0, 1, 1, 7]))); return sock.end(); }
        const results = rq.contexts.map((cx) => {
          const supported = cx.abstractSyntax === UID.VERIFICATION || cx.abstractSyntax === UID.MWL_FIND || cx.abstractSyntax === UID.MPPS || cx.abstractSyntax.startsWith(STORAGE_PREFIX);
          const ts = cx.abstractSyntax === UID.VERIFICATION && cx.transferSyntaxes.includes(UID.IMPLICIT_LE) ? UID.IMPLICIT_LE : cx.transferSyntaxes.includes(TS_EXPLICIT_LE) ? TS_EXPLICIT_LE : null;
          if (supported && ts) accepted.set(cx.id, { abstract: cx.abstractSyntax, ts });
          return { id: cx.id, result: !supported ? 3 : !ts ? 4 : 0, ts: ts ?? cx.transferSyntaxes[0] ?? UID.IMPLICIT_LE };
        });
        log("dicom_associated", { callingAet: rq.callingAet, accepted: accepted.size });
        return send(associateAc(rq, results, Math.min(maxPdu, 16 * 1024 * 1024)));
      }
      if (!rq) return sock.destroy();
      if (type === 0x04) {
        let p = 0;
        while (p + 6 <= body.length) {
          const len = body.readUInt32BE(p), ctxId = body.readUInt8(p + 4), hdr = body.readUInt8(p + 5), frag = body.subarray(p + 6, p + 4 + len);
          if (!accepted.has(ctxId)) return sock.destroy();
          const m = pending.get(ctxId) ?? { cmd: [], data: [] }; pending.set(ctxId, m);
          if (hdr & 1) m.cmd.push(frag); else m.data.push(frag);
          const last = !!(hdr & 2);
          if (last && hdr & 1) { const c = decodeCommand(Buffer.concat(m.cmd)); if (cu(c, 0x0800) === 0x0101) { const cmd = Buffer.concat(m.cmd); pending.delete(ctxId); busy = busy.then(() => onMessage(ctxId, cmd, null)).catch(() => { sock.destroy(); }); } }
          if (last && !(hdr & 1)) { const cmd = Buffer.concat(m.cmd), data = Buffer.concat(m.data); pending.delete(ctxId); busy = busy.then(() => onMessage(ctxId, cmd, data)).catch(() => { sock.destroy(); }); }
          p += 4 + len;
        }
        return;
      }
      if (type === 0x05) { busy = busy.then(() => { send(pdu(0x06, Buffer.alloc(4))); sock.end(); }); return; }
      if (type === 0x07) return sock.destroy();
    }
    sock.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 6) {
        const type = buf.readUInt8(0), len = buf.readUInt32BE(2);
        if (len > maxPdu) { send(pdu(0x07, Buffer.alloc(4))); return sock.destroy(); }
        if (buf.length < 6 + len) break;
        const body = buf.subarray(6, 6 + len); buf = buf.subarray(6 + len); onPdu(type, body);
      }
    });
    sock.on("error", () => sock.destroy());
  });
}
/** An Explicit VR LE data set received over the network, as a Part 10 file with the file meta the archive expects. */
function wrapPart10(data: Buffer, sopClass: string, sopInst: string): Buffer { const shell = encodePart10([], sopClass, sopInst); return Buffer.concat([shell, data]); }

/** The data set bytes of a Part 10 file (without preamble and file meta), as carried in a DIMSE message. */
export const part10Dataset = (b: Buffer): Buffer => { const metaLen = b.readUInt32LE(132 + 8); return b.subarray(132 + 12 + metaLen); };

/**
 * The gateway side of the listener: worklist queries and MPPS go to the centre's Radiology API with the gateway's service token (permission
 * radiology.gateway); images go to `forwardStore` (the archive's STOW or the encrypted store-and-forward queue). Each calling AE title maps to one machine.
 * The bridge refuses to start unless the API says radiology.edge_gateway is on for the organisation (launch-locked, OFF until a modality validation record).
 */
export async function gatewayBridge(o: { apiBase: string; token: string; machineByAet: Readonly<Record<string, string>>; forwardStore: ListenerHooks["store"]; fetch?: typeof fetch; today?: () => string; log?: (event: string, f: Record<string, unknown>) => void }): Promise<ListenerHooks> {
  const f = o.fetch ?? fetch; const hdr = { authorization: `Bearer ${o.token}`, "content-type": "application/json" };
  const status = await f(`${o.apiBase}/v1/gateway/listener-status`, { headers: hdr }).then((r) => r.json()).catch(() => ({ enabled: false })) as { enabled?: boolean };
  if (!status.enabled) throw new Error("EDGE_GATEWAY_OFF: radiology.edge_gateway is off for this organisation (launch-locked until a modality validation record exists)");
  const today = o.today ?? (() => new Date().toISOString().slice(0, 10));
  return {
    // R03: a radiation dose SR is read here and its values posted to the exam (by accession); the object is still archived. A network or server failure
    // refuses the store so the modality sends it again; an API refusal (unknown accession, already recorded) is logged without patient data.
    async store(i) {
      if (DOSE_SR_CLASSES.includes(i.sopClassUid)) {
        let dose: ReturnType<typeof parseDoseReport> = null; try { dose = parseDoseReport(i.part10); } catch { dose = null; }
        if (dose?.accessionNumber) {
          const r = await f(`${o.apiBase}/v1/gateway/dose`, { method: "POST", headers: hdr, body: JSON.stringify({ accessionNumber: dose.accessionNumber, studyInstanceUid: dose.studyInstanceUid, sopInstanceUid: dose.sopInstanceUid, ...dose.values }) }).catch(() => null);
          if (!r || r.status >= 500) return false;
          if (!r.ok && r.status !== 409) o.log?.("dose_report_refused", { status: r.status, aet: i.callingAet });
        }
      }
      return o.forwardStore(i);
    },
    async worklist(i) {
      const eq = o.machineByAet[i.callingAet]; if (!eq) return [];
      const r = await f(`${o.apiBase}/v1/modality-worklist?equipmentId=${encodeURIComponent(eq)}&date=${today()}`, { headers: hdr }); if (!r.ok) throw new Error(`worklist ${r.status}`);
      const body = await r.json() as { items: { dicomBase64: string; accession: string }[] };
      const want = (i.query.get(0x00080050)?.value as string | undefined)?.trim();
      return body.items.filter((x) => !want || want === "*" || x.accession === want).map((x) => part10Dataset(Buffer.from(x.dicomBase64, "base64")));
    },
    async mpps(i) {
      const msg = { ...mppsFromDataset(i.dataset, i.sopInstanceUid), stationAet: i.callingAet };
      const r = await f(`${o.apiBase}/v1/mpps`, { method: "POST", headers: hdr, body: JSON.stringify(msg) }); if (!r.ok) throw new Error(`mpps ${r.status}`);
    },
  };
}
