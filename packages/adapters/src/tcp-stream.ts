/**
 * Byte-stream transport for the engines provider families that are not HTTP (clamd INSTREAM for the upload malware scanner; also usable for MLLP).
 * Writes the payload, reads until the adapter's isComplete(buffer) says the answer is complete or the peer closes, with a hard timeout and a size cap.
 * Only hosts on the allow-list are reached (RM_PROVIDER_STREAM_HOSTS: host or host:port, comma separated); an empty list refuses every host, so a
 * scanner that is not deployed fails closed instead of being guessed. Nothing is logged: the payload is a patient's file.
 */
import net from "node:net";

export interface StreamRequestLike { host: string; port: number; payload: Buffer; timeoutMs: number; isComplete?: (b: Buffer) => boolean }
export class StreamTransportError extends Error { readonly code: "NETWORK" | "TIMEOUT" | "REJECTED"; constructor(code: "NETWORK" | "TIMEOUT" | "REJECTED", m: string) { super(m); this.name = "StreamTransportError"; this.code = code; } }
const MAX_REPLY = 64 * 1024;

export function parseAllowList(v: string | undefined): readonly string[] { return (v ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean); }
export function tcpStreamTransport(o: { allowedHosts: readonly string[]; connect?: typeof net.connect }) {
  const allowed = new Set(o.allowedHosts.map((h) => h.toLowerCase()));
  const connect = o.connect ?? net.connect;
  return (r: StreamRequestLike): Promise<Buffer> => new Promise((resolve, reject) => {
    const host = String(r.host ?? "").toLowerCase(); const port = Number(r.port);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return reject(new StreamTransportError("REJECTED", "the stream target is not valid"));
    if (!allowed.has(host) && !allowed.has(`${host}:${port}`)) return reject(new StreamTransportError("REJECTED", "the stream target is not on the allow-list (RM_PROVIDER_STREAM_HOSTS)"));
    const chunks: Buffer[] = []; let size = 0; let settled = false;
    const done = (err?: StreamTransportError) => { if (settled) return; settled = true; clearTimeout(timer); sock.destroy(); err ? reject(err) : resolve(Buffer.concat(chunks)); };
    const sock = connect({ host, port });
    const timer = setTimeout(() => done(new StreamTransportError("TIMEOUT", "the stream peer did not answer in time")), Math.max(100, Math.min(r.timeoutMs, 120_000)));
    sock.on("connect", () => sock.write(r.payload));
    sock.on("data", (b: Buffer) => { size += b.length; if (size > MAX_REPLY) return done(new StreamTransportError("REJECTED", "the stream reply is too large")); chunks.push(b); if (r.isComplete?.(Buffer.concat(chunks))) done(); });
    sock.on("end", () => done());
    sock.on("error", () => done(new StreamTransportError("NETWORK", "the stream peer could not be reached")));
  });
}
