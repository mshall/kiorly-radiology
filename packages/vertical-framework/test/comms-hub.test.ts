// KVF 1.7 comms-hub (S24 M3): the outbox row and the hub status callback shared by Radiology and Dental, with a fake SQL client recording the statements.
import test from "node:test";
import assert from "node:assert/strict";
import { commsOutboxRow, receiveHubStatus } from "../src/index.ts";
import type { HubStatusEvent } from "../src/index.ts";

type Q = { sql: string; params: unknown[] };
function fakeDb() {
  const seen = new Set<string>(); const log: Q[] = [];
  const c = { async query(sql: string, params: unknown[] = []) { log.push({ sql, params }); if (sql.startsWith("insert into inbound_events")) { const k = `${params[0]}:${params[1]}`; if (seen.has(k)) return { rows: [], rowCount: 0 }; seen.add(k); return { rows: [], rowCount: 1 }; } return { rows: [], rowCount: 1 }; } };
  return { log, db: { async tenant<T>(_o: string, fn: (x: typeof c) => Promise<T>) { return fn(c); }, async system<T>(fn: (x: typeof c) => Promise<T>) { return fn(c); } } };
}
const ev: HubStatusEvent = { eventId: "ev-1", type: "CommunicationDelivered", data: { orgId: "org_a", idempotencyKey: "rad:k1", communicationId: "cm_1" } };
const ports = (o: { verify?: boolean; parse?: HubStatusEvent | null; secrets?: string[] } = {}) => ({ secrets: o.secrets ?? ["callback-secret-0123456789"], verify: () => o.verify ?? true, parse: () => (o.parse === undefined ? ev : o.parse), audit: async () => {}, onEvent: async (_c: unknown, _o: string, e: HubStatusEvent) => { effects.push(e.type); } });
const effects: string[] = [];

test("outbox row: pending, due now, expires after the purpose's time-to-live", () => {
  const r = commsOutboxRow({ orgId: "org_a", idempotencyKey: "rad:k1", purpose: "RESULT_READY" }, { id: "row-1", nowMs: 1000, ttlSeconds: 60 });
  assert.equal(r.state, "PENDING"); assert.equal(r.nextAttemptAt, 1000); assert.equal(r.expiresAt, 61_000); assert.equal(r.attempts, 0);
});
test("status callback: not configured, bad signature and malformed events refused; applied once, replay is a duplicate; product effects run", async () => {
  const { db, log } = fakeDb();
  await assert.rejects(receiveHubStatus(db as never, "{}", {}, ports({ secrets: ["short"] })), (e: any) => e.code === "COMMS_NOT_CONFIGURED");
  await assert.rejects(receiveHubStatus(db as never, "{}", {}, ports({ verify: false })), (e: any) => e.code === "INVALID_SIGNATURE");
  await assert.rejects(receiveHubStatus(db as never, "{}", {}, ports({ parse: null })), (e: any) => e.code === "INVALID_INPUT");
  assert.equal((await receiveHubStatus(db as never, "{}", {}, ports())).status, "APPLIED");
  assert.equal((await receiveHubStatus(db as never, "{}", {}, ports())).status, "DUPLICATE");
  assert.deepEqual(effects, ["CommunicationDelivered"], "effects only once");
  assert.ok(log.some((q) => q.sql.startsWith("update comms_outbox set final_status") && q.params[1] === "rad:k1"));
});
