import { HmacAttestor, SimulatedPacs } from "@kiorly/radiology-domain";
import { Db } from "./db.ts";
import { TokenService } from "./auth.ts";
import { buildApp } from "./app.ts";
import { buildServer } from "./http.ts";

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
  db, attestor, tokens, imageSecret: env.RM_IMAGE_SECRET ?? "", identityKey: env.RM_IDENTITY_KEY, now: () => new Date().toISOString(), pacs: new SimulatedPacs(), patients: sim,
  pay: { async createCharge() { throw new Error("simulated pay not configured"); }, async refund() { throw new Error("simulated pay not configured"); } },
  notify: { async send() { return { delivered: false }; } },
});
buildServer(app, tokens).listen(Number(env.PORT ?? 4600), () => console.log("kiorly-radiology api (simulated adapters) listening"));
