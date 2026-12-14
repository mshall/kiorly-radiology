// GA readiness (4 Dec 2026, founder: Radiology "available like the other verticals"): a new centre signs up on its own (Lite), its owner is invited by phone
// for the Kiorly Passport sign-in, the base product and its modules are ON by default, gated flags stay OFF and only a Kiorly administrator switches one on,
// and the centre can see and activate a paid plan once Kiorly has priced it (no price = refused, never free).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { radiologyManifest } from "@kiorly/radiology-domain";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World } from "./helpers.ts";

const GATED = ["radiology.kiorly_pay", "radiology.dictation", "radiology.ai", "radiology.teleradiology", "radiology.vertical_events", "radiology.marketplace", "radiology.drive_sync", "radiology.comms_via_hub", "radiology.partner_api", "radiology.edge_gateway", "radiology.upload_scan", "radiology.provider_insurance", "radiology.provider_pacs", "radiology.provider_push", "radiology.pacs.managed", "radiology.portable_home", "radiology.enterprise_imaging", "radiology.reading_assignment"];
const BASE_ON = ["radiology.enabled", "radiology.queue", "radiology.inbound_inbox", "radiology.pacs.dicomweb", "radiology.online_booking", "radiology.structured_reporting", "radiology.equipment", "radiology.analytics", "radiology.self_checkin"];
let w: World;
before(async () => { w = await createWorld(); });
after(async () => { await w?.close(); });

test("manifest: GA; every launch-locked flag is OFF by default and every default-ON flag is unlocked", () => {
  assert.equal(radiologyManifest.status, "GA");
  for (const f of radiologyManifest.featureFlags) if (f.launchLocked) assert.equal(f.defaultOn, false, `${f.key} is gated, so OFF`);
  for (const k of GATED) assert.equal(radiologyManifest.featureFlags.find((f) => f.key === k)?.launchLocked, true, `${k} stays launch-locked`);
  for (const k of BASE_ON) assert.equal(radiologyManifest.featureFlags.find((f) => f.key === k)?.defaultOn, true, `${k} is ON by default`);
});

test("self-serve sign-up: a usable Lite centre with the owner invited by phone; base ON and gated OFF with no configuration; the staff app is open", async () => {
  await rejectsCode(w.app.signupCentre({ centreName: "X", ownerName: "Owner", ownerPhone: "+201000000001" }), "INVALID_INPUT");
  await rejectsCode(w.app.signupCentre({ centreName: "Nile Scan", ownerName: "Owner", ownerPhone: "12" }), "INVALID_INPUT");
  await rejectsCode(w.app.signupCentre({ centreName: "Nile Scan", ownerName: "Owner", ownerPhone: "+201000000001", modalities: ["PET"] }), "INVALID_INPUT");
  const r = await w.app.signupCentre({ centreName: "Nile Scan Centre", ownerName: "Synthetic Owner", ownerPhone: "+201000000001", modalities: ["XRAY", "US"] });
  assert.equal(r.edition, "LITE"); assert.equal(r.ownerInvited, true); assert.match(r.organizationId, /^rad_/);
  await rejectsCode(w.app.signupCentre({ centreName: "nile scan centre", ownerName: "Synthetic Owner", ownerPhone: "+201000000001" }), "DUPLICATE");
  const org = r.organizationId;
  const link = (await w.db.system((c) => c.query("select role, status, phone from staff_links where org_id=$1", [org]))).rows;
  assert.deepEqual(link.map((x) => [x.role, x.status]), [["admin", "INVITED"]]);
  const svc = (await w.db.system((c) => c.query("select modality from services where org_id=$1 order by modality", [org]))).rows.map((x) => x.modality);
  assert.deepEqual(svc, ["US", "XRAY"]);
  const owner = { ...who.admin(org), userId: "pp:synthetic-owner" };
  const { flags } = await w.app.features(owner);
  for (const k of BASE_ON) assert.equal(flags[k], true, `${k} ON`);
  for (const k of GATED) assert.equal(flags[k], false, `${k} OFF`);
  const boot = await w.app.mobileBootstrap(owner) as { entitlement: { enabled: boolean }; modules: { key: string; enabled: boolean }[] };
  assert.equal(boot.entitlement.enabled, true, "the staff app is open without a Kiorly administrator");
  assert.ok(boot.modules.some((m) => m.enabled));
  const audits = (await w.db.system((c) => c.query("select detail::text d from audit_log where org_id=$1 and action='ORG_SELF_SIGNUP'", [org]))).rows;
  assert.equal(audits.length, 1); assert.ok(!audits[0].d.includes("+201000000001") && !audits[0].d.includes("Nile"), "no phone or name in the audit detail");
});

test("flags: a centre switches its own modules off and on; switching ON a launch-locked flag is a Kiorly administrator's act", async () => {
  const S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ga" });
  await w.app.setConfig(who.admin(S.orgId), "flags", { enabled: [], disabled: ["radiology.analytics"] }, "we do not use dashboards");
  assert.equal((await w.app.features(who.admin(S.orgId))).flags["radiology.analytics"], false);
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "flags", { enabled: ["radiology.kiorly_pay"], gateEvidence: { "radiology.kiorly_pay": "self-declared" } }, "try"), "FORBIDDEN");
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "flags", { enabled: [], disabled: ["radiology.kiorly_pay"] }, "try"), "INVALID_CONFIG");
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.kiorly_pay"], gateEvidence: { "radiology.kiorly_pay": "FD-TEST: founder enabled for this centre" } }, "founder decision");
  assert.equal((await w.app.features(who.admin(S.orgId))).flags["radiology.kiorly_pay"], true);
  // the centre may edit its other switches while a gated flag Kiorly switched on stays on
  await w.app.setConfig(who.admin(S.orgId), "flags", { enabled: ["radiology.kiorly_pay"], gateEvidence: { "radiology.kiorly_pay": "FD-TEST: founder enabled for this centre" }, disabled: [] }, "dashboards back");
  const f = (await w.app.features(who.admin(S.orgId))).flags; assert.equal(f["radiology.kiorly_pay"], true); assert.equal(f["radiology.analytics"], true);
});

test("subscription for a new centre: Lite with the plans listed; no price = activation refused; once Kiorly prices the plan, the owner activates it", async () => {
  const r = await w.app.signupCentre({ centreName: "Delta Imaging", ownerName: "Synthetic Owner Two", ownerPhone: "+201000000002" });
  const owner = { ...who.admin(r.organizationId), userId: "pp:synthetic-owner-2" };
  const v = await w.app.subscriptionView(owner); assert.equal(v.edition, "LITE"); assert.equal(v.isOwner, true);
  assert.deepEqual(v.plans.map((p: any) => p.edition), ["LITE", "RADIOLOGY_PRO"]);
  await rejectsCode(w.app.subscriptionActivate(owner, { edition: "RADIOLOGY_PRO" }), "NO_ACTIVE_PRICE");
  await w.app.setPlanPrice(who.kiorly(r.organizationId), { edition: "RADIOLOGY_PRO", marketCode: "EG", interval: "MONTHLY", amountMinor: 250000, currency: "EGP" });
  const a = await w.app.subscriptionActivate(owner, { edition: "RADIOLOGY_PRO" }); assert.equal(a.activated, true); assert.equal(a.needsPaymentMethod, true);
  assert.equal((await w.app.subscriptionView(owner)).edition, "RADIOLOGY_PRO");
});
