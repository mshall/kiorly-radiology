import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyControlPlaneRequest } from "@kiorex/contracts";
import { workspaceGateOn, workspaceStale } from "../src/workspace-gate.ts";

const env = { KIOREX_WORKSPACE_CHECK_URL: "http://passport.test/", KIOREX_WORKSPACE_CHECK_KEY: "synthetic-check-key" };
const input = (contextId: string) => ({ sub: "s1", localOrgId: "o1", contextId });
const answer = (status: number) => (async () => new Response("{}", { status })) as unknown as typeof fetch;

test("workspace gate: off makes no call; only a 409 is stale; failures never block", async () => {
  const never = (async () => { throw new Error("called"); }) as unknown as typeof fetch;
  assert.equal(workspaceGateOn({}), false);
  assert.equal(await workspaceStale(input("c1"), {}, never), false);

  let sent: { url: string; init: RequestInit } | undefined;
  const send = (async (url: string, init: RequestInit) => { sent = { url, init }; return new Response("{}", { status: 409 }); }) as unknown as typeof fetch;
  assert.equal(await workspaceStale(input("c2"), env, send), true);
  assert.equal(sent?.url, "http://passport.test/api/workspaces/context/check");
  assert.equal((sent?.init.headers as Record<string, string>)["x-kiorly-product"], "radiology");

  for (const status of [200, 401, 404, 500]) assert.equal(await workspaceStale(input(`s${status}`), env, answer(status)), false);
  assert.equal(await workspaceStale(input("c3"), env, never), false);
  assert.equal(await workspaceStale(input("bad id!"), env, never), false);
});

test("workspace gate: authorize is observe-only, signed, and carries local ids", async () => {
  const on = { KIOREX_AUTHZ_OBSERVE: "true", KIOREX_IDENTITY_URL: "http://registry.test", KIOREX_IDENTITY_PRODUCT_KEY: "k", KIOREX_IDENTITY_PRODUCT_SECRET: "synthetic-secret" };
  let body = "";
  const send = (async (url: URL, init: RequestInit) => {
    body = String(init.body);
    assert.ok(verifyControlPlaneRequest({ headers: init.headers as Record<string, string>, method: "POST", path: url.pathname, body: Buffer.from(body), secret: on.KIOREX_IDENTITY_PRODUCT_SECRET }).ok);
    return Response.json({ allowed: false, reasons: ["UNMAPPED"] });
  }) as unknown as typeof fetch;
  assert.equal(await workspaceStale({ sub: "s2", localOrgId: "o1" }, on, send), false);
  assert.deepEqual(JSON.parse(body), { sub: "s2", permission: "VIEW_ORG", localOrgId: "o1" });
});
