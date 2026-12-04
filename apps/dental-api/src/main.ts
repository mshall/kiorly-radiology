import type { ImagingPort } from "@kiorly/dental-domain";
import { Db } from "./db.ts";
import { staffSignIn } from "./staff-signin.ts";
import { TokenService } from "./auth.ts";
import { buildApp } from "./app.ts";
import { buildServer } from "./http.ts";
import type { Notifier } from "./core.ts";
import { commsClient } from "@kiorex/engines";
import { createPayClient } from "@kiorex/pay-contract/client";
import { signControlPlaneRequest, verifyWebhook } from "@kiorex/contracts";
import { loadDentalConfig, simulatedImaging, simulatedNotifier, unconfiguredImaging, unconfiguredNotifier } from "./production.ts";

// Fails closed: refuses to start with any configuration problem (all listed at once). KD_MODE=simulated runs the in-process imaging and messaging simulators
// (local development, nothing leaves the system) and is refused on pilot and prod; KD_MODE=production runs no simulator: unconfigured dependencies fail closed.
const env = process.env;
const cfg = loadDentalConfig(env);
const db = new Db(cfg.databaseUrl);
await db.migrate();
const production = cfg.mode === "production";
const imaging: ImagingPort = production ? unconfiguredImaging : simulatedImaging;
const notifier: Notifier = production ? unconfiguredNotifier : simulatedNotifier;
const tokens = new TokenService(cfg.tokenSecret || undefined);
const app = buildApp({ db, tokens, imaging, notifier, productionMode: production,
  payClient: cfg.pay ? createPayClient({ baseUrl: cfg.pay.url, productKey: cfg.pay.productKey, productSecret: cfg.pay.productSecret, signer: signControlPlaneRequest as never }) as never : null, payCallbackSecrets: cfg.pay?.callbackSecrets ?? [], payVerify: verifyWebhook, now: () => new Date().toISOString(), kiorexReachable: () => true, commsCallbackSecrets: [env.KX_SECRET_COMMS_CALLBACK, env.KX_SECRET_COMMS_CALLBACK_PREVIOUS].filter((x): x is string => !!x) });
// ADR-101: comms_outbox dispatcher to the Kiorex MessagingHub; off unless KIOREX_COMMS_URL, KIOREX_COMMS_PRODUCT_KEY and KX_SECRET_COMMS_PRODUCT are all set (rows wait durably)
if (cfg.comms) {
  const http: commsClient.CommsHttp = async (r) => { const res = await fetch(r.url, { method: r.method, headers: r.headers, ...(r.body ? { body: r.body } : {}), signal: AbortSignal.timeout(r.timeoutMs) }); return { status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() }; };
  const dispatcher = new commsClient.CommsDispatcher(app.commsStore as unknown as commsClient.CommsOutboxStore, new commsClient.CommsClient({ baseUrl: cfg.comms.url, productKey: cfg.comms.productKey, secret: cfg.comms.secret, http }));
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
if (cfg.auditSealMinutes) setInterval(() => { app.auditSealTick().then((r) => { if (r.broken.length) console.error(JSON.stringify({ name: "audit_chain_broken", orgs: r.broken })); }).catch((e) => console.error(`worker audit-seal failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, cfg.auditSealMinutes * 60_000).unref();
// E46: background retry of failed inbound events (consent revocations), off unless KD_INBOX_TICK=on; the inbox itself needs dental.marketplace and the service identity.
if (cfg.inboxTick) setInterval(() => { app.inboxTick().catch((e) => console.error(`worker inbox failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 30_000).unref();
const server = buildServer(app, tokens, {
  staff: staffSignIn(db, tokens, env),
  devLogin: env.NODE_ENV !== "production", corsOrigins: cfg.corsOrigins, ...(cfg.metricsToken ? { metricsToken: cfg.metricsToken } : {}),
  // ready = the database answers AND every migration in this image is applied
  log: (l) => console.log(l), ready: async () => (await db.readiness()).ready, scrapeGauges: gauges,
});
server.listen(cfg.port, () => console.log(JSON.stringify({ msg: `kiorly-dental api listening (${cfg.mode})`, port: cfg.port, env: cfg.kxEnv })));
const stop = () => { server.close(() => { void db.close().then(() => process.exit(0)); }); setTimeout(() => process.exit(1), 10_000).unref(); };
process.on("SIGTERM", stop); process.on("SIGINT", stop);
// ADR-101 retention: hourly, rows final more than 7 days ago keep only recipient ref/kind/subjectRef and lose their variables (push tokens, contact data). Always on (no-op when empty); KD_COMMS_PURGE=off stops it.
if (cfg.commsPurge) setInterval(() => { app.commsStore.purgeFinal(Date.now()).catch((e) => console.error(`worker comms-purge failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 3_600_000).unref();
