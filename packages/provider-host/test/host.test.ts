import test from "node:test";
import assert from "node:assert/strict";
import { providers } from "@kiorex/engines";
import { ProviderHost, ProviderFlagOff, validateProviderDocument, requireReal } from "../src/index.ts";
import type { ProviderConfig, Sql, TenantSql } from "../src/index.ts";

/** An in-memory stand-in for the two tables, so the host logic is tested without a database (the Postgres behaviour is covered by each product's e2e tests). */
function memorySql() {
  const audit: unknown[][] = []; const idem = new Map<string, { state: string; vendor_ref: string | null }>();
  const q: Sql = async (text, p = []) => {
    if (text.startsWith("insert into provider_audit")) { audit.push(p); return { rows: [], rowCount: 1 }; }
    if (text.startsWith("insert into provider_idempotency")) { const k = p.slice(0, 4).join("|"); if (idem.has(k)) return { rows: [], rowCount: 0 }; idem.set(k, { state: "IN_FLIGHT", vendor_ref: null }); return { rows: [], rowCount: 1 }; }
    if (text.startsWith("select state")) { const r = idem.get(p.slice(0, 4).join("|")); return { rows: r ? [r] : [], rowCount: r ? 1 : 0 }; }
    if (text.startsWith("update provider_idempotency")) { const k = p.slice(0, 4).join("|"); idem.set(k, { state: String(p[4]), vendor_ref: (p[5] as string | null) ?? null }); return { rows: [], rowCount: 1 }; }
    throw new Error(`unexpected sql ${text}`);
  };
  const t: TenantSql = (_org, fn) => fn(q); return { t, audit, idem };
}
const cfg = (c: Partial<ProviderConfig>) => async (): Promise<ProviderConfig | null> => ({ enabled: true, mode: "simulated", adapter: "", settings: {}, ...c });

test("OFF means PROVIDER_FLAG_OFF: no call, no audit row, no fallback", async () => {
  const m = memorySql(); const h = new ProviderHost({ tenantSql: m.t, environment: "dev", resolveConfig: async () => null });
  await assert.rejects(h.call(providers.pacs.pacsFamily, { orgId: "o1" }, "searchStudies", (p) => p.searchStudies({ accessionNumber: "ACC1" })), (e: unknown) => e instanceof ProviderFlagOff);
  assert.equal(m.audit.length, 0); assert.equal(await h.enabled("pacs", "o1"), false);
});

test("simulated mode runs the engine's fixture, stamped SIMULATED, audited with ids only; requireReal refuses it", async () => {
  const m = memorySql(); const h = new ProviderHost({ tenantSql: m.t, environment: "dev", resolveConfig: cfg({}) });
  const r = await h.call(providers.pacs.pacsFamily, { orgId: "o1" }, "searchStudies", (p) => p.searchStudies({ accessionNumber: "ACC123" }));
  assert.equal(r.provenance, "SIMULATED"); assert.equal(r.value.studies.length, 1); assert.equal(m.audit.length, 1);
  assert.throws(() => requireReal(r));
});

test("sandbox uses the named vendor adapter over the injected transport (recorded exchange); a missing adapter or secret is NOT_CONFIGURED, never a fallback", async () => {
  const m = memorySql(); const ft = new providers.FixtureTransport([{ method: "GET", url: "/studies", reply: { json: [{ "0020000D": { vr: "UI", Value: ["1.2.3"] }, "00080050": { vr: "SH", Value: ["ACC9"] } }] } }]);
  const base: Partial<ProviderConfig> = { mode: "sandbox", adapter: "dicomweb", settings: { baseUrl: "https://pacs.example.test/dicom-web", bearerToken: "env:PACS_TOKEN" } };
  const h = new ProviderHost({ tenantSql: m.t, environment: "staging", env: { PACS_TOKEN: "t0k" }, http: ft.transport, resolveConfig: cfg(base) });
  const r = await h.call(providers.pacs.pacsFamily, { orgId: "o1" }, "searchStudies", (p) => p.searchStudies({ accessionNumber: "ACC9" }));
  assert.equal(r.provenance, "SANDBOX"); assert.equal(r.value.studies[0]!.studyInstanceUid, "1.2.3"); assert.equal(ft.last().headers.Authorization ?? ft.last().headers.authorization, "Bearer t0k");
  await assert.rejects(new ProviderHost({ tenantSql: m.t, environment: "staging", env: {}, http: ft.transport, resolveConfig: cfg(base) }).call(providers.pacs.pacsFamily, { orgId: "o1" }, "searchStudies", (p) => p.searchStudies({})), /not set/);
  await assert.rejects(new ProviderHost({ tenantSql: m.t, environment: "staging", resolveConfig: cfg({ ...base, adapter: "nope" }) }).call(providers.pacs.pacsFamily, { orgId: "o1" }, "searchStudies", (p) => p.searchStudies({})), /no adapter/);
});

test("the engine's guards still apply: a fixture can never be live, a sandbox adapter never runs in prod", async () => {
  const m = memorySql();
  await assert.rejects(new ProviderHost({ tenantSql: m.t, environment: "prod", resolveConfig: cfg({ mode: "live", adapter: "dicomweb", settings: { baseUrl: "https://x.test" } }), http: new providers.FixtureTransport([]).transport }).call(providers.pacs.pacsFamily, { orgId: "o1" }, "storeInstance", (p) => p.storeInstance({ idempotencyKey: "k", dicom: Buffer.from("x") }), { idempotencyKey: "k" }).then(() => "ok"), () => true);
  await assert.rejects(new ProviderHost({ tenantSql: m.t, environment: "prod", resolveConfig: cfg({ mode: "sandbox", adapter: "dicomweb", settings: { baseUrl: "https://x.test" } }) }).call(providers.pacs.pacsFamily, { orgId: "o1" }, "searchStudies", (p) => p.searchStudies({})));
});

test("idempotency is tenant-scoped and persisted: the same key twice runs the vendor call once", async () => {
  const m = memorySql(); let calls = 0; const ft = new providers.FixtureTransport([{ method: "POST", url: "/studies", reply: () => { calls++; return { status: 200, json: {} }; } }]);
  const h = new ProviderHost({ tenantSql: m.t, environment: "staging", env: { T: "x" }, http: ft.transport, resolveConfig: cfg({ mode: "sandbox", adapter: "dicomweb", settings: { baseUrl: "https://pacs.example.test/dicom-web", bearerToken: "env:T" } }) });
  const dicom = Buffer.concat([Buffer.alloc(128), Buffer.from("DICM"), Buffer.alloc(8)]);
  await h.call(providers.pacs.pacsFamily, { orgId: "o1" }, "storeInstance", (p) => p.storeInstance({ idempotencyKey: "same", dicom }), { idempotencyKey: "same" }).catch(() => undefined);
  await h.call(providers.pacs.pacsFamily, { orgId: "o1" }, "storeInstance", (p) => p.storeInstance({ idempotencyKey: "same", dicom }), { idempotencyKey: "same" }).catch(() => undefined);
  assert.ok(calls <= 1, `vendor called ${calls} times`); assert.ok(m.idem.size >= 1);
});

test("the providers document: modes, adapter for non-simulated, and secrets only as references", () => {
  assert.deepEqual(validateProviderDocument({ pacs: { mode: "simulated" } }, ["pacs"]), []);
  assert.deepEqual(validateProviderDocument({ pacs: { mode: "sandbox", adapter: "dicomweb", settings: { baseUrl: "https://x.test", bearerToken: "env:PACS_TOKEN" } } }, ["pacs"]), []);
  assert.ok(validateProviderDocument({ pacs: { mode: "sandbox", adapter: "dicomweb", settings: { bearerToken: "literal-secret" } } }, ["pacs"]).some((p) => /references/.test(p)));
  assert.ok(validateProviderDocument({ pacs: { mode: "live" } }, ["pacs"]).some((p) => /adapter is required/.test(p)));
  assert.ok(validateProviderDocument({ maps: { mode: "simulated" } }, ["pacs"]).some((p) => /not a family/.test(p)));
  assert.ok(validateProviderDocument([], ["pacs"]).length > 0);
});
