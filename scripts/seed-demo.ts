// Demo and training data for a local development database (RM_MODE=simulated only). Synthetic people. Usage:
//   DATABASE_URL=postgres://... RM_TOKEN_SECRET=... node scripts/seed-demo.ts [orgId] [YYYY-MM-DD]
// Refuses to run against NODE_ENV=production and never touches an existing organisation (a second run for the same id stops with DUPLICATE).
import { HmacAttestor, SimulatedPacs } from "@kiorly/radiology-domain";
import { Db } from "../apps/api/src/db.ts";
import { TokenService } from "../apps/api/src/auth.ts";
import { buildApp } from "../apps/api/src/app.ts";
import { seedDemo } from "../apps/api/src/seed.ts";

const env = process.env;
if (env.NODE_ENV === "production") throw new Error("the demo seed never runs in production");
if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const db = new Db(env.DATABASE_URL); await db.migrate();
const pacs = new SimulatedPacs();
const app = buildApp({ db, attestor: new HmacAttestor("demo-attestation-secret-0123456789abcdef"), pacs, tokens: new TokenService("demo-token-secret-0123456789abcdef0123"), imageSecret: "demo-image-secret-0123456789abcdef01", identityKey: "demo-identity-key-0123456789", now: () => new Date().toISOString(),
  patients: { async confirmIdentity(key, proof) { return proof === `ok:${key}`; }, async findDuplicates() { return []; } },
  pay: { async createCharge() { throw new Error("no payment provider in the demo"); }, async refund() { throw new Error("no payment provider in the demo"); } }, notify: { async send() { return { delivered: true }; } } });
const orgId = process.argv[2] ?? "demo-imaging", date = process.argv[3] ?? new Date().toISOString().slice(0, 10);
const out = await seedDemo(app, { orgId, date, registerStudy: (uid, key) => pacs.registerStudyPatient(uid, key) });
console.log(JSON.stringify({ organizationId: out.organizationId, patients: out.patients.length, releasedReport: out.released.reportId, draftReport: out.draft.reportId, criticalReport: out.critical.reportId }, null, 2));
await db.close();
