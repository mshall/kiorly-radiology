import { HmacAttestor, SimulatedPacs } from "@kiorly/radiology-domain";
import { Db } from "./db.ts";
import { TokenService } from "./auth.ts";
import { buildApp } from "./app.ts";
import { buildServer } from "./http.ts";
import { MockKiorexPassportClient, RealKiorexPassportClient, passportMode } from "./kiorex-passport.client.ts";

// Fails closed: refuses to start without real secrets (no defaults). PSP, PACS and notification adapters are NOT wired here:
// ports are filled with in-process simulators only when RM_MODE=simulated (local development), never silently.
const env = process.env;
if (env.RM_MODE !== "simulated") throw new Error("Real PACS, Pay and notification adapters are not implemented yet; start with RM_MODE=simulated for local development only.");
const db = new Db(env.DATABASE_URL ?? "");
await db.migrate();
const tokens = new TokenService(env.RM_TOKEN_SECRET);
const attestor = new HmacAttestor(env.RM_ATTESTATION_SECRET);
const sim = { async confirmIdentity() { return false; }, async findDuplicates() { return []; } };
const app = buildApp({
  db, attestor, tokens, imageSecret: env.RM_IMAGE_SECRET ?? "", identityKey: env.RM_IDENTITY_KEY, now: () => new Date().toISOString(), passport: passportDeps(env), pacs: new SimulatedPacs(), patients: sim,
  pay: { async createCharge() { throw new Error("simulated pay not configured"); }, async refund() { throw new Error("simulated pay not configured"); } },
  notify: { async send() { return { delivered: false }; } },
});
buildServer(app, tokens).listen(Number(env.PORT ?? 4600), () => console.log("kiorly-radiology api (simulated adapters) listening"));

/** Kiorex Passport scan: KIOREX_PASSPORT_MODE=mock (default) or real. Real needs the registered RADIOLOGY partner: KIOREX_BASE_URL, KIOREX_PARTNER_CLIENT_KEY and KIOREX_PARTNER_CLIENT_SECRET (its webhook secret). */
function passportDeps(e: NodeJS.ProcessEnv) {
  if (passportMode(e) !== "real") return { client: new MockKiorexPassportClient(), conn: () => null };
  const baseUrl = e.KIOREX_BASE_URL, clientKey = e.KIOREX_PARTNER_CLIENT_KEY, clientSecret = e.KIOREX_PARTNER_CLIENT_SECRET;
  return { client: new RealKiorexPassportClient(), conn: () => (baseUrl && clientKey && clientSecret ? { baseUrl, clientKey, clientSecret } : null) };
}
