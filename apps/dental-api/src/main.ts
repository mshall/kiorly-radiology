import type { ImagingPort } from "@kiorly/dental-domain";
import { Db } from "./db.ts";
import { TokenService } from "./auth.ts";
import { buildApp } from "./app.ts";
import { buildServer } from "./http.ts";

// Fails closed: refuses to start without real secrets (no defaults). The radiology adapter behind ImagingPort is not wired here; a
// simulated port is used only when KD_MODE=simulated (local development), never silently.
const env = process.env;
if (env.KD_MODE !== "simulated") throw new Error("The real radiology ImagingPort adapter is not implemented yet; start with KD_MODE=simulated for local development only.");
const db = new Db(env.DATABASE_URL ?? "");
await db.migrate();
const imaging: ImagingPort = { async requestReferral(i) { return { referralRef: `sim-${i.referralId}` }; } };
const app = buildApp({ db, tokens: new TokenService(env.KD_TOKEN_SECRET), imaging, now: () => new Date().toISOString(), kiorexReachable: () => true });
buildServer(app, new TokenService(env.KD_TOKEN_SECRET), { devLogin: env.NODE_ENV !== "production" }).listen(Number(env.PORT ?? 4700), () => console.log("kiorly-dental api (simulated adapters) listening"));
