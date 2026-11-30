import { dentalManifest, validateDentalConfig } from "@kiorly/dental-domain";
import { DomainError } from "@kiorly/vertical-framework";
import { audit, verifyAuditChain } from "./db.ts";
import type { Tx } from "./db.ts";
import { KNOWN_ENTITLEMENTS, KNOWN_FLAGS, arr, bad, ident, isoDate, notFound, obj, oneOf, str, patientDob, num } from "./core.ts";
import type { Deps, Op, Rec } from "./core.ts";
import type { Principal } from "./auth.ts";

const CONFIG_KEYS = ["numbering", "arabicDigits", "currency", "perio", "minorAgeYears", "imagingMaxAgeDays", "chairTurnoverMinutes", "defaultLabTurnaroundDays", "sterilization"];
const LAYERS = ["MARKET", "ORGANIZATION"] as const;
const FLAG_DEF = new Map(dentalManifest.featureFlags.map((f) => [f.key, f]));

async function nextConfigVersion(c: Tx, orgId: string, key: string, layer: string): Promise<number> {
  await c.query("select pg_advisory_xact_lock(hashtext($1))", [`config:${orgId}:${key}:${layer}`]);
  return ((await c.query("select coalesce(max(version),0)::int v from config where org_id=$1 and key=$2 and layer=$3", [orgId, key, layer])).rows[0].v as number) + 1;
}

export function adminApi(d: Deps, op: Op) {
  const layerPerm = (layer: string) => (layer === "MARKET" ? ["@KIORLY_ADMIN"] : ["dental.admin", "@KIORLY_ADMIN"]);

  /** Kiorly staff provisioning of a tenant. Nothing is on until a flag and an entitlement are granted. */
  async function provisionOrganization(p: Principal, i: Rec) {
    if (p.role !== "KIORLY_ADMIN") throw new DomainError("FORBIDDEN", "platform admin only");
    const id = ident(i.id, "id");
    return d.db.system(async (c) => {
      await c.query("insert into organizations(id,name,structure,kiorex,host_verticals,country,marketplace_enabled) values($1,$2,$3,$4,$5,$6,$7)",
        [id, str(i.name, "name", 120), oneOf(i.structure, "structure", ["INDEPENDENT_ORGANIZATION", "INTEGRATED_DEPARTMENT"]), oneOf(i.kiorex, "kiorex", ["CONNECTED", "DISCONNECTED"]), arr<string>(i.hostVerticals ?? [], "hostVerticals").map((v) => ident(v, "hostVerticals")), i.country ? str(i.country, "country", 2) : "EG", i.marketplaceEnabled === true]);
      await audit(c, id, p.userId, "provision-organization", "organization", id, { structure: i.structure, kiorex: i.kiorex });
      return { id };
    });
  }

  const setFlags = op({ name: "set-flags", perm: ["@KIORLY_ADMIN", "dental.admin"], write: true, admin: true, entity: "flags", org: (i: Rec) => ident(i.orgId, "orgId") }, async (x, i) => {
    const flags = obj(i.flags, "flags"); const evidence = i.gateEvidence ? obj(i.gateEvidence, "gateEvidence") : {};
    for (const [k, v] of Object.entries(flags)) {
      const def = FLAG_DEF.get(k);
      if (!def) throw new DomainError("UNKNOWN_FLAG", `${k} is not a flag of the dental manifest (safety controls have no flag)`);
      if (typeof v !== "boolean") throw bad(`${k} must be true or false`);
      if (v && k === "dental.ai") throw new DomainError("CLINICAL_AI_LOCKED", "clinical AI stays disabled");
      if (v && def.launchLocked && !(typeof evidence[k] === "string" && evidence[k].trim())) throw new DomainError("GATE_EVIDENCE_REQUIRED", `${k} is launch-locked: gate evidence reference required`);
    }
    for (const [k, v] of Object.entries(flags)) await x.c.query("insert into flag_state(org_id,key,enabled,gate_evidence,updated_by) values($1,$2,$3,$4,$5) on conflict (org_id,key) do update set enabled=$3, gate_evidence=$4, updated_by=$5, updated_at=now()", [x.orgId, k, v, evidence[k] ?? null, x.p.userId]);
    return { id: x.orgId, flags: Object.fromEntries((await x.c.query("select key, enabled from flag_state where org_id=$1", [x.orgId])).rows.map((r) => [r.key, r.enabled])) };
  });

  const setEntitlements = op({ name: "set-entitlements", perm: ["@KIORLY_ADMIN"], write: true, admin: true, entity: "entitlements", org: (i: Rec) => ident(i.orgId, "orgId") }, async (x, i) => {
    const keys = arr<string>(i.keys, "keys");
    for (const k of keys) if (!KNOWN_ENTITLEMENTS.includes(k)) throw new DomainError("UNKNOWN_ENTITLEMENT", `${String(k)} is not an entitlement of the dental manifest`);
    await x.c.query("update entitlements set granted=false, granted_by=$2, updated_at=now() where org_id=$1", [x.orgId, x.p.userId]);
    for (const k of keys) await x.c.query("insert into entitlements(org_id,key,granted,granted_by) values($1,$2,true,$3) on conflict (org_id,key) do update set granted=true, granted_by=$3, updated_at=now()", [x.orgId, k, x.p.userId]);
    return { id: x.orgId, keys };
  });

  const setMarketplaceSwitch = op({ name: "set-marketplace-switch", perm: ["dental.admin", "@KIORLY_ADMIN"], write: true, admin: true, entity: "organization" }, async (x, i: Rec) => {
    if (typeof i.enabled !== "boolean") throw bad("enabled must be true or false");
    await x.c.query("update organizations set marketplace_enabled=$2 where id=$1", [x.orgId, i.enabled]);
    return { id: x.orgId, enabled: i.enabled };
  });

  const setConfig = op({ name: "set-config", perm: ["dental.admin", "@KIORLY_ADMIN"], write: true, admin: true, entity: "config" }, async (x, i: Rec) => {
    const layer = oneOf(i.layer, "layer", LAYERS);
    if (layer === "MARKET" && x.p.role !== "KIORLY_ADMIN") throw new DomainError("FORBIDDEN", "market configuration is platform-managed");
    const value = obj(i.value, "value"); const reason = str(i.reason, "reason", 300);
    const unknown = Object.keys(value).filter((k) => !CONFIG_KEYS.includes(k));
    if (unknown.length) throw new DomainError("CONFIG_INVALID", `unknown settings: ${unknown.join(", ")}`);
    const issues = validateDentalConfig(value);
    if (issues.length) throw new DomainError("CONFIG_INVALID", issues.join("; "));
    const version = await nextConfigVersion(x.c, x.orgId, "dental", layer);
    await x.c.query("insert into config(org_id,key,layer,version,value,created_by,reason) values($1,'dental',$2,$3,$4,$5,$6)", [x.orgId, layer, version, JSON.stringify(value), x.p.userId, reason]);
    return { id: `dental:${layer}`, version };
  });

  const rollbackConfig = op({ name: "rollback-config", perm: ["dental.admin", "@KIORLY_ADMIN"], write: true, admin: true, entity: "config" }, async (x, i: Rec) => {
    const layer = oneOf(i.layer, "layer", LAYERS);
    if (layer === "MARKET" && x.p.role !== "KIORLY_ADMIN") throw new DomainError("FORBIDDEN", "market configuration is platform-managed");
    const to = num(i.toVersion, "toVersion"); const reason = str(i.reason, "reason", 300);
    const old = await x.c.query("select value from config where org_id=$1 and key='dental' and layer=$2 and version=$3", [x.orgId, layer, to]);
    if (!old.rowCount) throw notFound(`config version ${to}`);
    const version = await nextConfigVersion(x.c, x.orgId, "dental", layer);
    await x.c.query("insert into config(org_id,key,layer,version,value,created_by,reason) values($1,'dental',$2,$3,$4,$5,$6)", [x.orgId, layer, version, JSON.stringify(old.rows[0].value), x.p.userId, `rollback to ${to}: ${reason}`]);
    return { id: `dental:${layer}`, version, restoredFrom: to };
  });

  const configHistory = op({ name: "config-history", perm: ["dental.view", "dental.admin"] }, async (x, i: Rec) => {
    const layer = oneOf(i.layer, "layer", LAYERS);
    return { layer, versions: (await x.c.query("select version, value, created_by, reason, created_at from config where org_id=$1 and key='dental' and layer=$2 order by version", [x.orgId, layer])).rows };
  });
  const effectiveConfig = op({ name: "effective-config", perm: ["dental.view", "dental.admin"] }, async (x) => ({ config: await x.cfg() }));

  const setPriceList = op({ name: "set-price-list", perm: ["dental.admin"], write: true, admin: true, entity: "price-list" }, async (x, i: Rec) => {
    const currency = str(i.currency, "currency", 3); const prices = obj(i.pricesMinor, "pricesMinor");
    if (!/^[A-Z]{3}$/.test(currency)) throw bad("currency must be ISO 4217");
    for (const [k, v] of Object.entries(prices)) if (!Number.isInteger(v) || (v as number) < 0) throw bad(`price for ${k} must be a whole number of minor units`);
    const version = await nextConfigVersion(x.c, x.orgId, "price_list", "ORGANIZATION");
    await x.c.query("insert into config(org_id,key,layer,version,value,created_by,reason) values($1,'price_list','ORGANIZATION',$2,$3,$4,$5)", [x.orgId, version, JSON.stringify({ currency, pricesMinor: prices }), x.p.userId, str(i.reason ?? "price list update", "reason", 300)]);
    return { id: "price_list", version };
  });
  const getPriceList = op({ name: "get-price-list", perm: ["dental.view", "dental.billing.view", "dental.admin"] }, async (x) => {
    const r = await x.c.query("select value, version from config where org_id=$1 and key='price_list' order by version desc limit 1", [x.orgId]);
    return r.rowCount ? { ...(r.rows[0].value as Rec), version: r.rows[0].version } : { currency: (await x.cfg()).currency, pricesMinor: {}, version: 0 };
  });

  const mode = op({ name: "mode", perm: ["dental.view", "dental.admin"] }, async (x) => ({ mode: x.mode, flags: [...x.flags].sort(), structure: x.org.structure, kiorex: x.org.kiorex }));

  const registerPatient = op({ name: "register-patient", perm: ["dental.chart", "dental.admin", "dental.plan"], write: true, entity: "patient" }, async (x, i: Rec) => {
    const ref = ident(i.patientRef, "patientRef"); const dob = isoDate(i.dob, "dob").slice(0, 10);
    await x.c.query("insert into patients(org_id,patient_ref,dob) values($1,$2,$3)", [x.orgId, ref, dob]);
    return { id: ref, patientRef: ref };
  });
  const getPatient = op({ name: "get-patient", perm: ["dental.view"] }, async (x, i: { patientRef: string }) => ({ id: i.patientRef, patientRef: i.patientRef, dob: await patientDob(x.c, x.orgId, i.patientRef) }));

  const auditTrail = op({ name: "audit-trail", perm: ["dental.admin"] }, async (x) => ({
    chainValid: await verifyAuditChain(x.c, x.orgId),
    entries: (await x.c.query("select id, actor, action, entity, entity_id, at, hash from audit_log where org_id=$1 order by id desc limit 200", [x.orgId])).rows,
  }));

  return { provisionOrganization, setFlags, setEntitlements, setMarketplaceSwitch, setConfig, rollbackConfig, configHistory, effectiveConfig, setPriceList, getPriceList, mode, registerPatient, getPatient, auditTrail };
}
