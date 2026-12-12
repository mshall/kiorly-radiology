import { test } from "node:test";
import assert from "node:assert/strict";
import { dryRunMapping, verifyControlPlaneRequest, type LocalIdentityRecord } from "@kiorly/contracts";
import { registryResolver } from "../src/identity-resolver.ts";

const env = { KIORLY_IDENTITY_URL: "http://registry.test/", KIORLY_IDENTITY_PRODUCT_KEY: "synthetic-key", KIORLY_IDENTITY_PRODUCT_SECRET: "synthetic-secret" };
const record: LocalIdentityRecord = { contractVersion: "1", product: "RADIOLOGY", kind: "PRACTITIONER", localOrgId: "o1", localId: "p1", market: "EG", nameEn: "Synthetic Person", licences: [{ authority: "EG_X", number: "1" }] };

test("registry resolver: standalone without config, signed without names, safe when the registry fails", async () => {
  assert.equal(registryResolver({}), undefined);
  assert.equal(registryResolver({ ...env, KIORLY_IDENTITY_PRODUCT_SECRET: "" }), undefined);

  const send = (async (url: URL, init: RequestInit) => {
    const body = String(init.body);
    assert.equal(url.href, "http://registry.test/api/v1/identity-resolver/matches");
    assert.ok(!body.includes("Synthetic Person"));
    assert.ok(verifyControlPlaneRequest({ headers: init.headers as Record<string, string>, method: "POST", path: url.pathname, body: Buffer.from(body), secret: env.KIORLY_IDENTITY_PRODUCT_SECRET }).ok);
    return Response.json({ matches: [{ canonicalId: "c1", status: "VERIFIED", matchedBy: "LICENCE" }] });
  }) as unknown as typeof fetch;
  const found = await dryRunMapping([record], registryResolver(env, send));
  assert.equal(found.proposals[0]?.canonicalId, "c1");

  const down = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
  assert.deepEqual((await dryRunMapping([record], registryResolver(env, down))).counts, { REGISTRY_UNAVAILABLE: 1 });
});
