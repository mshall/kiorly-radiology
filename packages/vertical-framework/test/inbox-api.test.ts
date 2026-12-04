// KVF S24 inbox API with DB-free fakes: a fake runner/store that mimics the engines InboxRunner (dedupe, retry, dead letter, replay) and a fake SQL client.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DomainError, PermanentError, inboxApi, parseInboundEnvelope } from "../src/index.ts";
import type { InboxHandler, InboundEnvelope } from "../src/index.ts";

type Row = { org_id: string; source: string; event_id: string; event_type: string; state: string; attempts: number; payload: unknown; next_attempt_at: string };
function world(opts: { flag?: boolean } = {}) {
  const rows: Row[] = []; const audits: { action: string; entityId: string; detail: Record<string, unknown> }[] = []; const effects: string[] = [];
  const client = { async query(sql: string, params: unknown[] = []) {
    if (sql.startsWith("select source, event_id, event_type, state")) return { rows: rows.filter((r) => !params[0] || r.state === params[0]).map((r) => ({ source: r.source, event_id: r.event_id, event_type: r.event_type, state: r.state })), rowCount: 0 };
    if (sql.startsWith("select source, event_id, event_type from inbound_events")) return { rows: rows.filter((r) => r.org_id === params[0] && (params[1] as string[]).includes(r.event_id) && r.state === "DEAD"), rowCount: 0 };
    if (sql.startsWith("select org_id, source, payload from inbound_events")) return { rows: rows.filter((r) => r.state === "FAILED" && r.next_attempt_at <= String(params[0])), rowCount: 0 };
    throw new Error(`unexpected sql ${sql.slice(0, 60)}`);
  } };
  const db = { tenant: <T>(_o: string, fn: (c: typeof client) => Promise<T>) => fn(client), system: <T>(fn: (c: typeof client) => Promise<T>) => fn(client) };
  const find = (o: string, c: string, e: string) => rows.find((r) => r.org_id === o && r.source === c && r.event_id === e);
  const store = { async find(o: string, c: string, e: string) { const r = find(o, c, e); return r ? { orgId: o, consumer: c, eventId: e, eventType: r.event_type, state: r.state as never, attempts: r.attempts, nextAttemptAt: new Date(r.next_attempt_at), lastError: null, receivedAt: new Date(), processedAt: null } as never : null; },
    async save(x: { orgId: string; consumer: string; eventId: string; state: string }) { const r = find(x.orgId, x.consumer, x.eventId); if (r) r.state = x.state; } };
  const registered = new Map<string, (o: string, p: unknown) => Promise<void>>();
  const runner = {
    async deliver(ev: { orgId: string; consumer: string; eventId: string; eventType: string; payload: unknown }, effect: (tx: unknown) => Promise<void>) {
      let r = find(ev.orgId, ev.consumer, ev.eventId);
      if (r?.state === "PROCESSED" || r?.state === "DEAD") return "DUPLICATE";
      if (!r) { r = { org_id: ev.orgId, source: ev.consumer, event_id: ev.eventId, event_type: ev.eventType, state: "FAILED", attempts: 0, payload: ev.payload, next_attempt_at: "2000-01-01T00:00:00.000Z" }; rows.push(r); }
      try { await effect(client); r.state = "PROCESSED"; return "APPLIED"; } catch { r.attempts++; if (r.attempts >= 3) { r.state = "DEAD"; return "DEAD_LETTERED"; } r.state = "FAILED"; return "RETRY_SCHEDULED"; }
    },
    register(c: string, fn: (o: string, p: unknown) => Promise<void>) { registered.set(c, fn); },
    async replayAndApply(o: string, c: string, ids: string[]) { const out = []; for (const id of ids) { const r = find(o, c, id)!; try { await registered.get(c)!(o, r.payload); r.state = "PROCESSED"; out.push({ outcome: "APPLIED" }); } catch { r.state = "FAILED"; out.push({ outcome: "RETRY_SCHEDULED" }); } } return { results: out }; },
  };
  let failOnce = false; let malformed = false;
  const handlers: Record<string, InboxHandler<typeof client>> = {
    async ThingHappened(_c, org, source, e) { if (malformed) throw new PermanentError("bad field"); if (failOnce) { failOnce = false; throw new Error("transient"); } effects.push(`${org}:${source}:${e.eventId}:${JSON.stringify(e.data)}`); },
  };
  type P = { orgId: string; userId: string; role: string; perms: string[] };
  const api = inboxApi<P, typeof client>({ db, now: () => "2027-02-10T08:00:00.000Z", store: store as never, runner: runner as never, handlers, who: (p) => ({ orgId: p.orgId, userId: p.userId, isService: p.role === "SERVICE" }),
    canDeliver: (p) => p.perms.includes("x.inbox.deliver") || p.perms.includes("x.partner.inbox"), canReplay: (p) => p.perms.includes("x.inbox.replay"),
    flagOn: async () => opts.flag ?? true, flagKey: "x.inbound_inbox", audit: async (_c, _o, _a, action, _e, id, detail) => { audits.push({ action, entityId: id, detail }); },
    redact: (e) => { const { consentToken, ...rest } = e.data; return { ...e, data: consentToken === undefined ? rest : { ...rest, consentTokenHash: `sha:${createHash("sha256").update(String(consentToken)).digest("hex")}` } }; } });
  return { api, rows, audits, effects, set: { failOnce: () => { failOnce = true; }, malformed: (v: boolean) => { malformed = v; } } };
}
const svc = (perms = ["x.inbox.deliver"]) => ({ orgId: "org-a", userId: "svc", role: "SERVICE", perms });
const ev = (id: string, data: Record<string, unknown> = { n: 1 }): InboundEnvelope => ({ eventId: id, type: "ThingHappened", aggregateType: "Thing", aggregateId: "t1", occurredAt: "2027-02-10T07:00:00.000Z", data });

test("deliver: service identity and the delivery port (a partner-relay permission counts), envelope checks, flag; applied once, redelivery is a duplicate", async () => {
  const w = world();
  await assert.rejects(w.api.deliverInbound({ ...svc(), role: "STAFF" }, { source: "kiorex", event: ev("e1") }), (e: DomainError) => e.code === "FORBIDDEN");
  await assert.rejects(w.api.deliverInbound(svc([]), { source: "kiorex", event: ev("e1") }), (e: DomainError) => e.code === "FORBIDDEN");
  await assert.rejects(w.api.deliverInbound(svc(), { source: "bad source!", event: ev("e1") }), (e: DomainError) => e.code === "INVALID_INPUT");
  await assert.rejects(w.api.deliverInbound(svc(), { source: "kiorex", event: { ...ev("e1"), data: [] } }), (e: DomainError) => e.code === "INVALID_INPUT");
  assert.equal((await w.api.deliverInbound(svc(["x.partner.inbox"]), { source: "kiorex", event: ev("e1") })).outcome, "APPLIED");
  assert.equal((await w.api.deliverInbound(svc(), { source: "kiorex", event: ev("e1") })).outcome, "DUPLICATE");
  assert.equal(w.effects.length, 1);
  assert.equal((await w.api.deliverInbound(svc(), { source: "kiorex", event: { ...ev("e2"), type: "Unknown" } })).outcome, "IGNORED_NO_CONSUMER");
  const off = world({ flag: false }); await assert.rejects(off.api.deliverInbound(svc(), { source: "kiorex", event: ev("e1") }), (e: DomainError) => e.code === "FEATURE_DISABLED" && e.details?.key === "x.inbound_inbox");
});

test("stored payload is redacted (the consent token is kept only as a hash); a malformed event is dead at once; replay needs names and a reason, is audited, skips non-dead events", async () => {
  const w = world();
  await w.api.deliverInbound(svc(), { source: "kiorex", event: ev("e3", { consentToken: "secret-token-value" }) });
  assert.ok(!JSON.stringify(w.rows).includes("secret-token-value")); assert.ok(JSON.stringify(w.rows).includes(`sha:${createHash("sha256").update("secret-token-value").digest("hex")}`));
  w.set.malformed(true); assert.equal((await w.api.deliverInbound(svc(), { source: "kiorex", event: ev("e4") })).outcome, "DEAD_LETTERED"); w.set.malformed(false);
  const ops = { orgId: "org-a", userId: "ops-1", role: "STAFF", perms: ["x.inbox.replay"] };
  await assert.rejects(w.api.replayInbound({ ...ops, perms: [] }, { eventIds: ["e4"], reason: "fixed" }), (e: DomainError) => e.code === "FORBIDDEN");
  await assert.rejects(w.api.replayInbound(ops, { eventIds: [], reason: "fixed" }), (e: DomainError) => e.code === "INVALID_INPUT");
  await assert.rejects(w.api.replayInbound(ops, { eventIds: ["e4"], reason: "x" }), (e: DomainError) => e.code === "REASON_REQUIRED");
  const r = await w.api.replayInbound(ops, { eventIds: ["e4", "e3"], reason: "handler fixed" });
  assert.deepEqual(r.results, [{ eventId: "e4", outcome: "APPLIED" }, { eventId: "e3", outcome: "SKIPPED" }]);
  assert.equal(w.audits[0]!.action, "INBOX_REPLAYED"); assert.equal(w.audits[0]!.detail.reason, "handler fixed");
  assert.deepEqual((await w.api.listInbound(ops, "DEAD")), []); await assert.rejects(w.api.listInbound(ops, "WEIRD"), (e: DomainError) => e.code === "INVALID_INPUT");
});

test("a transient failure is retried by the tick and then applied", async () => {
  const w = world(); w.set.failOnce();
  assert.equal((await w.api.deliverInbound(svc(), { source: "kiorex", event: ev("e5") })).outcome, "RETRY_SCHEDULED");
  assert.deepEqual(await w.api.inboxTick(), { retried: 1, applied: 1, dead: 0 });
  assert.equal(w.effects.length, 1);
});

test("parseInboundEnvelope refuses missing fields without echoing content", () => {
  assert.throws(() => parseInboundEnvelope({ ...ev("e6"), eventId: "" }), (e: DomainError) => e.code === "INVALID_INPUT" && !e.message.includes("ThingHappened"));
  assert.throws(() => parseInboundEnvelope(null), (e: DomainError) => e.code === "INVALID_INPUT");
});
