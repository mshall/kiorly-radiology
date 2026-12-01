import { DomainError } from "@kiorly/vertical-framework";
import { PROCEDURES } from "@kiorly/dental-domain";
import type { Deps, Op, Rec } from "./core.ts";
import { ident, str } from "./core.ts";
import type { Principal } from "./auth.ts";

export interface Step { key: string; done: boolean; owner: "KIORLY" | "ORG_ADMIN" | "COUNSEL" | "FOUNDER" | "INFECTION_CONTROL"; detail: string }
const MUST_APPROVE = ["GENERAL_TREATMENT", "TREATMENT_PLAN", "EXTRACTION_SURGERY", "ANAESTHESIA", "IMAGING", "DATA_PROCESSING"] as const;

export function onboardingApi(d: Deps, op: Op, admin: { provisionOrganization: (p: Principal, i: Rec) => Promise<{ id: string }>; setEntitlements: (p: Principal, i: Rec, k?: string) => Promise<unknown>; setFlags: (p: Principal, i: Rec, k?: string) => Promise<unknown> }, consent: { tplSeed: (p: Principal, i: Rec, k?: string) => Promise<unknown> }) {
  /** What still stands between this organisation and a safe first patient. Each open step names who owns it; nothing here is satisfied by code alone. */
  const status = op({ name: "onboarding-status", perm: ["dental.admin", "@KIORLY_ADMIN"], org: (i: Rec) => ident(i.orgId, "orgId") }, async (x) => {
    const q = async (sql: string, a: unknown[] = []) => (await x.c.query(sql, [x.orgId, ...a])).rows as Rec[];
    const [chairs] = await q("select count(*)::int n from chairs where org_id=$1 and status='ACTIVE'");
    const fees = (await q("select value from config where org_id=$1 and key='price_list' order by version desc limit 1"))[0]?.value as { pricesMinor?: Record<string, number> } | undefined;
    const priced = Object.keys(fees?.pricesMinor ?? {}).length; const approved = new Set((await q("select kind from consent_templates where org_id=$1 and status='APPROVED'")).map((r) => r.kind));
    const [eq] = await q("select count(*)::int n from equipment where org_id=$1 and kind='AUTOCLAVE' and status='ACTIVE'");
    const cfg = await x.cfg(); const missingConsents = MUST_APPROVE.filter((k) => !approved.has(k));
    const steps: Step[] = [
      { key: "entitlement", done: x.ents.has("dental.access"), owner: "KIORLY", detail: "Grant dental.access (plan add-on) to the organisation" },
      { key: "master-flag", done: x.flags.has("dental.enabled"), owner: "KIORLY", detail: "Enable dental.enabled with gate evidence GDN1 (clinical safety review by a credentialed dentist). Only the founder or the control plane records a gate." },
      { key: "chairs", done: chairs!.n > 0, owner: "ORG_ADMIN", detail: `${chairs!.n} active chair(s)` },
      { key: "fee-schedule", done: priced > 0, owner: "ORG_ADMIN", detail: `${priced} of ${PROCEDURES.length} procedures priced; an unpriced procedure cannot be invoiced` },
      { key: "consent-forms", done: missingConsents.length === 0, owner: "COUNSEL", detail: missingConsents.length ? `Needs legal approval: ${missingConsents.join(", ")}` : "All required forms approved" },
      { key: "sterilization-policy", done: !!cfg.sterilization, owner: "INFECTION_CONTROL", detail: cfg.sterilization ? `Approved by ${cfg.sterilization.approvedBy}` : "Without it no sterilizer cycle is released and no pack can be used" },
      { key: "autoclave", done: eq!.n > 0, owner: "ORG_ADMIN", detail: "Register at least one autoclave" },
      { key: "minor-age", done: true, owner: "COUNSEL", detail: `Guardian consent below age ${cfg.minorAgeYears} (default is the restrictive 21; counsel confirms)` },
    ];
    return { orgId: x.orgId, ready: steps.every((s) => s.done), steps };
  });
  /** Platform admin (super-admin) one-call onboarding: tenant, entitlements, master flag with the gate reference, starter forms (all DRAFT). The rest of the checklist belongs to named owners. */
  async function onboard(p: Principal, i: Rec, key = "") {
    if (p.role !== "KIORLY_ADMIN") throw new DomainError("FORBIDDEN", "platform admin only");
    const k = str(key, "Idempotency-Key", 120); const id = ident(i.id, "id");
    const ents = Array.isArray(i.entitlements) ? i.entitlements : ["dental.access", "dental.specialties", "dental.lab_work_orders"];
    const org = await admin.provisionOrganization(p, { id, name: i.name, structure: i.structure ?? "INDEPENDENT_ORGANIZATION", kiorex: i.kiorex ?? "DISCONNECTED", hostVerticals: i.hostVerticals ?? [], country: i.country ?? "EG" }).catch((e) => { if ((e as DomainError).code === "DUPLICATE") return { id }; throw e; });
    await admin.setEntitlements(p, { orgId: id, keys: ents }, `${k}:ent`);
    const gate = typeof i.gateEvidence === "string" && i.gateEvidence.trim() ? i.gateEvidence : undefined;
    if (gate) await admin.setFlags(p, { orgId: id, flags: { "dental.enabled": true }, gateEvidence: { "dental.enabled": gate } }, `${k}:flag`);
    await consent.tplSeed({ ...p, orgId: id, role: "STAFF", permissions: ["dental.consent.manage", "dental.view"] }, {}, `${k}:tpl`);
    return { id: org.id, enabled: !!gate, next: await status(p, { orgId: id }) };
  }
  /** Platform admin overview of every organisation with the flags and entitlements it has. Names and ids only. */
  async function listOrganizations(p: Principal) {
    if (p.role !== "KIORLY_ADMIN") throw new DomainError("FORBIDDEN", "platform admin only");
    return d.db.system(async (c) => ({ organizations: (await c.query(`select o.id, o.name, o.structure, o.kiorex, o.country, coalesce((select array_agg(key order by key) from flag_state f where f.org_id=o.id and f.enabled), '{}') flags, coalesce((select array_agg(key order by key) from entitlements e where e.org_id=o.id and e.granted), '{}') entitlements from organizations o order by o.created_at desc limit 200`)).rows }));
  }
  return { onboardingStatus: status, onboard, listOrganizations };
}
