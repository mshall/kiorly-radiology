import type { ImagingPort } from "@kiorly/dental-domain";
import { Db } from "./db.ts";
import { TokenService } from "./auth.ts";
import { buildApp } from "./app.ts";
import { buildServer } from "./http.ts";
import type { Notifier } from "./core.ts";
import { commsClient } from "@kiorex/engines";

// Fails closed: refuses to start without real secrets (no defaults). Adapters that need a vendor or another team's endpoint (radiology imaging, a messaging
// provider) are simulated, and only when KD_MODE=simulated is set explicitly; there is no silent fallback in production.
const env = process.env;
if (env.KD_MODE !== "simulated") throw new Error("The real radiology ImagingPort and messaging adapters are not implemented yet; start with KD_MODE=simulated (nothing leaves the system).");
const db = new Db(env.DATABASE_URL ?? "");
await db.migrate();
const imaging: ImagingPort = { async requestReferral(i) { return { referralRef: `sim-${i.referralId}` }; } };
const notifier: Notifier = { mode: "simulated", async send(i) { return { providerRef: `sim-${i.idempotencyKey}` }; } };
const tokens = new TokenService(env.KD_TOKEN_SECRET);
const app = buildApp({ db, tokens, imaging, notifier, now: () => new Date().toISOString(), kiorexReachable: () => true, commsCallbackSecrets: [env.KX_SECRET_COMMS_CALLBACK, env.KX_SECRET_COMMS_CALLBACK_PREVIOUS].filter((x): x is string => !!x) });
// ADR-101: comms_outbox dispatcher to the Kiorex MessagingHub; off unless KIOREX_COMMS_URL, KIOREX_COMMS_PRODUCT_KEY and KX_SECRET_COMMS_PRODUCT are all set (rows wait durably)
if (env.KIOREX_COMMS_URL && env.KIOREX_COMMS_PRODUCT_KEY && env.KX_SECRET_COMMS_PRODUCT) {
  const http: commsClient.CommsHttp = async (r) => { const res = await fetch(r.url, { method: r.method, headers: r.headers, ...(r.body ? { body: r.body } : {}), signal: AbortSignal.timeout(r.timeoutMs) }); return { status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() }; };
  const dispatcher = new commsClient.CommsDispatcher(app.commsStore as unknown as commsClient.CommsOutboxStore, new commsClient.CommsClient({ baseUrl: env.KIOREX_COMMS_URL, productKey: env.KIOREX_COMMS_PRODUCT_KEY, secret: env.KX_SECRET_COMMS_PRODUCT, http }));
  setInterval(() => { dispatcher.tick().catch((e) => console.error(`worker comms failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 5_000).unref();
}
const gauges = async () => db.system(async (c) => {
  const one = async (sql: string) => Number((await c.query(sql)).rows[0]?.n ?? 0);
  return {
    kd_outbox_pending: await one("select count(*) n from outbox where status='PENDING'"), kd_outbox_dead: await one("select count(*) n from outbox where status='DEAD'"),
    kd_reminders_pending: await one("select count(*) n from reminders where state='PENDING' and scheduled_for < now()"), kd_reminders_failed: await one("select count(*) n from reminders where state='FAILED'"),
    kd_sterilizer_cycles_quarantined: await one("select count(*) n from sterilizer_cycles where decision<>'RELEASED' and not recalled"), kd_sterilizer_cycles_recalled: await one("select count(*) n from sterilizer_cycles where recalled"),
  };
});
// E48: scheduled audit-chain verify and seal, off unless KD_AUDIT_SEAL_MINUTES is set. A chain that does not verify is never sealed and is logged by organisation id.
if (env.KD_AUDIT_SEAL_MINUTES && Number(env.KD_AUDIT_SEAL_MINUTES) > 0) setInterval(() => { app.auditSealTick().then((r) => { if (r.broken.length) console.error(JSON.stringify({ name: "audit_chain_broken", orgs: r.broken })); }).catch((e) => console.error(`worker audit-seal failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, Number(env.KD_AUDIT_SEAL_MINUTES) * 60_000).unref();
// E46: background retry of failed inbound events (consent revocations), off unless KD_INBOX_TICK=on; the inbox itself needs dental.marketplace and the service identity.
if (env.KD_INBOX_TICK === "on") setInterval(() => { app.inboxTick().catch((e) => console.error(`worker inbox failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 30_000).unref();
const server = buildServer(app, tokens, {
  devLogin: env.NODE_ENV !== "production", corsOrigins: (env.KD_CORS_ORIGINS ?? "").split(",").filter(Boolean), ...(env.KD_METRICS_TOKEN ? { metricsToken: env.KD_METRICS_TOKEN } : {}),
  log: (l) => console.log(l), ready: async () => { try { await db.pool.query("select 1"); return true; } catch { return false; } }, scrapeGauges: gauges,
});
server.listen(Number(env.PORT ?? 4700), () => console.log(JSON.stringify({ msg: "kiorly-dental api listening (simulated adapters)", port: Number(env.PORT ?? 4700) })));
const stop = () => { server.close(() => { void db.close().then(() => process.exit(0)); }); setTimeout(() => process.exit(1), 10_000).unref(); };
process.on("SIGTERM", stop); process.on("SIGINT", stop);
// ADR-101 retention: hourly, rows final more than 7 days ago keep only recipient ref/kind/subjectRef and lose their variables (push tokens, contact data). Always on (no-op when empty); KD_COMMS_PURGE=off stops it.
if (env.KD_COMMS_PURGE !== "off") setInterval(() => { app.commsStore.purgeFinal(Date.now()).catch((e) => console.error(`worker comms-purge failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 3_600_000).unref();
