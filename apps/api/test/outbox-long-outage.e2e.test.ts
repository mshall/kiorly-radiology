// F-03 follow-up (V20.2 section 12): the Radiology outbound outbox survives a long Kiorly outage. Real Postgres, fake clock (dispatchOutbox takes `now`), stub sender.
import test, { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { PermanentDeliveryError } from "@kiorly/vertical-framework";
import { buildSite, createWorld, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";
import { dispatchOutbox, outboxApi, outboxBreaker, outboxReport } from "../src/outbox.ts";

const H = 3_600_000;
let w: World; let S: Site; let seq = 0;
const ENV = ["OUTBOX_DEAD_AFTER_MS", "OUTBOX_BREAKER_THRESHOLD", "OUTBOX_BREAKER_COOLDOWN_MS", "OUTBOX_PARKED_RETRY_MS"];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "f03" }); });
after(async () => { await w.close(); });
afterEach(() => { outboxBreaker.reset(); for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]!; } });

/** a PENDING row of a routed type; `hold` is its aggregate (RadiologyReport:<reportId>) */
async function row(hold: string, at: Date) {
  const name = "RadiologyReportReleased"; const n = ++seq;
  const ev = { eventId: `f03-${n}`, name, version: "1", occurredAt: at.toISOString(), tenantId: S.orgId, idempotencyKey: `${name}:f03-${n}`, payload: { reportId: hold } };
  return (await w.db.system((c) => c.query(`insert into outbox(org_id, idempotency_key, event, status, next_attempt_at, created_at) values($1,$2,$3,'PENDING',$4,$4) returning id::text as id`, [S.orgId, ev.idempotencyKey, JSON.stringify(ev), at]))).rows[0].id as string;
}
const get = async (id: string) => (await w.db.system((c) => c.query("select status, attempts, last_error, next_attempt_at, horizon_started_at from outbox where id = $1::bigint", [id]))).rows[0] as { status: string; attempts: number; last_error: string | null; horizon_started_at: Date | null };
const sender = (up: () => boolean) => { const calls: string[] = []; return { calls, send: async (ev: unknown) => { calls.push((ev as { eventId: string }).eventId); if (!up()) throw new Error("HTTP_503"); } }; };

test("a 6 hour outage kills nothing; after recovery the aggregate's events arrive oldest first, exactly once", async () => {
  const t0 = new Date(Date.now() - 7 * H);
  let up = false; const s = sender(() => up);
  const ids = [await row("h-a", t0), await row("h-a", t0), await row("h-a", t0)];
  for (let ms = 0; ms <= 6 * H; ms += 30_000) await dispatchOutbox(w.db, s.send, new Date(t0.getTime() + ms), { random: () => 0.5 });
  const mid = await Promise.all(ids.map(get));
  assert.deepEqual(mid.map((r) => r.status), ["PENDING", "PENDING", "PENDING"], "no event died in 6 h of outage (the old policy: DEAD after about 4 minutes)");
  assert.ok(mid[0]!.attempts > 8, `the head is parked, not dropped (attempts ${mid[0]!.attempts})`);
  assert.equal(mid[1]!.attempts + mid[2]!.attempts, 0, "followers of one aggregate wait behind their head");
  up = true; s.calls.length = 0;
  for (let i = 0; i < 6; i++) await dispatchOutbox(w.db, s.send, new Date(t0.getTime() + 8 * H + i * 60_000), { random: () => 0.5 });
  assert.deepEqual((await Promise.all(ids.map(get))).map((r) => r.status), ["SENT", "SENT", "SENT"]);
  const order = s.calls.filter((c) => c.startsWith("f03-"));
  assert.equal(order.length, 3, "each event delivered exactly once");
  assert.deepEqual(order, [...order].sort((a, b) => Number(a.slice(4)) - Number(b.slice(4))), "oldest first");
});

test("past the horizon the row is DEAD; an audited replay starts a fresh horizon", async () => {
  process.env.OUTBOX_DEAD_AFTER_MS = String(2 * H);
  const t0 = new Date(Date.now() - 4 * H);
  const s = sender(() => false);
  const id = await row("h-b", t0);
  await dispatchOutbox(w.db, s.send, new Date(t0.getTime() + H));
  assert.equal((await get(id)).status, "PENDING", "inside the horizon");
  await dispatchOutbox(w.db, s.send, new Date(t0.getTime() + 3 * H));
  const dead = await get(id); assert.equal(dead.status, "DEAD"); assert.match(dead.last_error ?? "", /^HORIZON/);
  const api = outboxApi({ db: w.db, now: () => new Date(t0.getTime() + 3 * H).toISOString() });
  const owner = { ...who.admin(S.orgId), userId: "ops-1", permissions: ["radiology.view", "radiology.inbox.replay"] };
  const out = await api.replayOutbound(owner as never, { ids: [id], reason: "kiorly receiver fixed" });
  assert.equal(out.results[0]!.outcome, "REQUEUED");
  const re = await get(id); assert.equal(re.status, "PENDING"); assert.ok(re.horizon_started_at, "replay anchor set");
  await dispatchOutbox(w.db, s.send, new Date(t0.getTime() + 3.5 * H));
  assert.equal((await get(id)).status, "PENDING", "the horizon runs from the replay, not from creation (a 4 h old row survives a failure)");
  const rep = await api.outboxReport(owner as never);
  assert.ok(rep.retrying + rep.waiting >= 1);
  await assert.rejects(async () => api.outboxReport({ ...owner, permissions: ["radiology.view"] } as never), /radiology.inbox.replay/);
});

test("an open breaker holds the herd: 3 calls not 30; no attempt spent on held rows; one probe after the cooldown; recovery closes it", async () => {
  process.env.OUTBOX_BREAKER_THRESHOLD = "3"; process.env.OUTBOX_BREAKER_COOLDOWN_MS = "30000";
  let up = false; const s = sender(() => up);
  const t0 = new Date(Date.now() - H);
  const ids: string[] = []; for (let i = 0; i < 30; i++) ids.push(await row(`h-c-${i}`, t0));
  const r1 = await dispatchOutbox(w.db, s.send, new Date(t0.getTime() + 1000), { random: () => 0.5 });
  assert.equal(s.calls.length, 3); assert.ok((r1.skippedByBreaker ?? 0) >= 27);
  const untouched = (await Promise.all(ids.map(get))).filter((r) => r.attempts === 0).length;
  assert.ok(untouched >= 27, `held rows spent no attempt (${untouched})`);
  await dispatchOutbox(w.db, s.send, new Date(t0.getTime() + 20_000));
  assert.equal(s.calls.length, 3, "still open inside the cooldown");
  await dispatchOutbox(w.db, s.send, new Date(t0.getTime() + 40_000));
  assert.equal(s.calls.length, 4, "after the cooldown exactly one probe");
  up = true;
  for (let i = 0; i < 4; i++) await dispatchOutbox(w.db, s.send, new Date(t0.getTime() + 2 * H + i * 60_000));
  assert.equal((await Promise.all(ids.map(get))).filter((r) => r.status === "SENT").length, 30);
  assert.equal(outboxBreaker.isOpen("kiorly"), false);
});

test("a permanent refusal is DEAD at once, does not open the breaker and unblocks the aggregate's next event", async () => {
  process.env.OUTBOX_BREAKER_THRESHOLD = "2";
  const t0 = new Date(Date.now() - H);
  const a = await row("h-d", t0), b = await row("h-d", t0);
  const order: string[] = [];
  const evA = (await w.db.system((c) => c.query("select event->>'eventId' e from outbox where id=$1::bigint", [a]))).rows[0].e as string;
  const send = async (ev: unknown) => { const id = (ev as { eventId: string }).eventId; order.push(id); if (id === evA) throw new PermanentDeliveryError("HTTP_422", "refused"); };
  const r1 = await dispatchOutbox(w.db, send, new Date(t0.getTime() + 1000));
  assert.equal((await get(a)).status, "DEAD"); assert.equal(r1.dead, 1);
  assert.equal(order[0], evA, "the head was attempted first; the follower only after it was settled");
  assert.equal((await get(b)).status, "SENT", "a DEAD head no longer blocks: the follower goes in the same sweep");
  assert.equal(outboxBreaker.isOpen("kiorly"), false);
});

test("report counts waiting, retrying, parked and dead without payloads", async () => {
  const t0 = new Date(Date.now() - H);
  const [a, b, c2] = [await row("h-e1", t0), await row("h-e2", t0), await row("h-e3", t0)];
  await w.db.system((c) => c.query("update outbox set attempts = case id when $1::bigint then 0 when $2::bigint then 3 else 12 end where id = any($3::bigint[])", [a, b, [a, b, c2]]));
  const base = await outboxReport(w.db, S.orgId, new Date());
  assert.ok(base.waiting >= 1 && base.retrying >= 1 && base.parked >= 1);
  assert.ok(!JSON.stringify(base).includes("payload"));
});
