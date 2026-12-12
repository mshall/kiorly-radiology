// The upload malware scanner for real: the engines clamd protocol (zINSTREAM, zPING) over this package's TCP stream transport, against a local ClamAV
// container (scripts/clamav-test-env.sh up). EICAR is found, a clean file is clean, the allow-list refuses other hosts, a dead scanner is an error.
// Skipped when the container is not running, unless KX_REQUIRE_CLAMAV=1 (then it fails).
import test, { before } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { providers } from "@kiorly/engines";
import { tcpStreamTransport } from "../src/index.ts";

const HOST = "127.0.0.1", PORT = Number(process.env.KX_CLAMAV_PORT ?? 13310);
let up = false;
before(async () => {
  up = await new Promise<boolean>((r) => { const s = net.connect({ host: HOST, port: PORT }); s.once("connect", () => { s.destroy(); r(true); }); s.once("error", () => r(false)); });
  if (!up && process.env.KX_REQUIRE_CLAMAV) throw new Error("the ClamAV container is required (scripts/clamav-test-env.sh up)");
});
const t = (name: string, fn: () => Promise<void>) => test(name, async (ctx) => { if (!up) return ctx.skip("ClamAV container not running"); await fn(); });
const stream = tcpStreamTransport({ allowedHosts: [HOST] });
const done = (b: Buffer) => b.includes(0) || b.includes(10);
const scan = async (bytes: Buffer) => providers.malware.parseClamd((await stream({ host: HOST, port: PORT, payload: providers.malware.instream(bytes), timeoutMs: 20_000, isComplete: done })).toString("latin1"));

t("PING answers PONG", async () => { assert.equal((await stream({ host: HOST, port: PORT, payload: Buffer.from("zPING\0"), timeoutMs: 3000, isComplete: done })).toString("latin1").replace(/\0/g, "").trim(), "PONG"); });
t("the EICAR test file is INFECTED; a clean DICOM-like file is CLEAN", async () => {
  const eicar = await scan(Buffer.from(providers.malware.EICAR)); assert.equal(eicar.verdict, "INFECTED"); assert.match(eicar.signature ?? "", /Eicar/i);
  assert.equal((await scan(Buffer.concat([Buffer.alloc(128), Buffer.from("DICM"), Buffer.from("synthetic clean content".repeat(50))]))).verdict, "CLEAN");
});
test("only allow-listed hosts are reached; an unreachable scanner is a network error (fail closed)", async () => {
  await assert.rejects(tcpStreamTransport({ allowedHosts: [] })({ host: HOST, port: PORT, payload: Buffer.from("zPING\0"), timeoutMs: 1000 }), (e: any) => e.code === "REJECTED");
  await assert.rejects(stream({ host: "10.0.0.1", port: PORT, payload: Buffer.from("zPING\0"), timeoutMs: 1000 }), (e: any) => e.code === "REJECTED");
  await assert.rejects(stream({ host: HOST, port: 1, payload: Buffer.from("zPING\0"), timeoutMs: 2000 }), (e: any) => e.code === "NETWORK" || e.code === "TIMEOUT");
});
