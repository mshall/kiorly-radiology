import { makerChecker } from "@kiorly/engines";
import { credentialStanding } from "./credentials.ts";
import { DomainError, MODALITIES } from "@kiorly/radiology-domain";
import type { ScreeningRule } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import { flagOn } from "./pacs-integration.ts";
import type { Deps } from "./deps.ts";
import { getConfig } from "./setup.ts";

/**
 * E22 Clinical Safety: screening rules with maker-checker approval and versions (platform/engines/safety-rules.ts, over Postgres).
 * Flag `radiology.safety.rule_approval` (launch-locked, OFF). While it is OFF nothing changes: rules come from the `screening_rules` configuration as before.
 * Once ON, ONLY approved versions fire; the configuration list is ignored. The approver must hold the approve permission, a clinical role (radiologist or screening
 * clinician), a verified credential and an unexpired licence, and must not be the author. The reviewer id on a firing rule is the approver, never typed text.
 * CAUTION when switching on for an existing organisation: its configured rules stop firing until each is re-submitted and approved (the screening then reports coverage gaps and needs a physician, which is the safe direction).
 */
export const FLAG_RULE_APPROVAL = "radiology.safety.rule_approval";
const TRIGGERS = ["YES", "NO", "UNKNOWN_OR_YES"], SEVERITIES = ["REVIEW", "BLOCK_UNTIL_PHYSICIAN"];
const bad = (m: string) => new DomainError("INVALID_INPUT", m);

export interface ScreeningRuleSet { rules: ScreeningRule[]; source: "APPROVED_VERSIONS" | "CONFIG"; versions: Record<string, number> }
/** The rules the screening evaluates for this organisation, and where they came from. */
export async function screeningRulesFor(c: Tx, orgId: string): Promise<ScreeningRuleSet> {
  if (!(await flagOn(c, orgId, FLAG_RULE_APPROVAL))) return { rules: await getConfig<ScreeningRule[]>(c, orgId, "screening_rules", []), source: "CONFIG", versions: {} };
  const rows = (await c.query("select rule_id, version, rule, approver from screening_rule_versions where org_id=$1 and state='APPROVED' order by rule_id", [orgId])).rows;
  const versions: Record<string, number> = {};
  const rules = rows.map((r) => { versions[r.rule_id as string] = Number(r.version); const x = r.rule as Omit<ScreeningRule, "id" | "clinicallyReviewedBy">; return { id: r.rule_id as string, modalities: x.modalities, questionKey: x.questionKey, triggerAnswer: x.triggerAnswer, severity: x.severity, clinicallyReviewedBy: r.approver as string }; });
  return { rules, source: "APPROVED_VERSIONS", versions };
}

function cleanRule(v: unknown): Omit<ScreeningRule, "id" | "clinicallyReviewedBy"> {
  if (!v || typeof v !== "object") throw bad("rule is required"); const r = v as Record<string, unknown>;
  const mods = r.modalities === "ALL" ? "ALL" : Array.isArray(r.modalities) && r.modalities.length && r.modalities.every((m) => typeof m === "string" && m in MODALITIES) ? (r.modalities as ScreeningRule["modalities"]) : null;
  if (!mods) throw bad("modalities must be ALL or a list of known modalities");
  if (typeof r.questionKey !== "string" || !/^[a-z][a-z0-9_]{1,59}$/.test(r.questionKey)) throw bad("questionKey must be lower-case letters, digits and underscores");
  if (!TRIGGERS.includes(r.triggerAnswer as string)) throw bad(`triggerAnswer must be one of ${TRIGGERS.join(", ")}`);
  if (!SEVERITIES.includes(r.severity as string)) throw bad(`severity must be one of ${SEVERITIES.join(", ")}`);
  return { modalities: mods, questionKey: r.questionKey, triggerAnswer: r.triggerAnswer as ScreeningRule["triggerAnswer"], severity: r.severity as ScreeningRule["severity"] };
}
const ruleId = (v: unknown) => { if (typeof v === "string" && /^[A-Za-z0-9_.:-]{1,60}$/.test(v)) return v; throw bad("ruleId must be 1 to 60 safe characters"); };

export function safetyRulesApi(d: Deps) {
  const { db } = d;
  const gate = async (c: Tx, orgId: string) => { if (!(await flagOn(c, orgId, FLAG_RULE_APPROVAL))) throw new DomainError("FEATURE_DISABLED", `${FLAG_RULE_APPROVAL} is off for this organisation`); };
  const canRead = (p: Principal) => { if (!p.permissions.includes("radiology.safety.rule.approve")) requirePermission(p, "radiology.admin"); };

  async function draftScreeningRule(p: Principal, i: { ruleId?: unknown; rule?: unknown }) {
    requirePermission(p, "radiology.admin"); const id = ruleId(i.ruleId); const rule = cleanRule(i.rule);
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId); await c.query("select pg_advisory_xact_lock(hashtext($1))", [`rules:${p.orgId}:${id}`]);
      const version = Number((await c.query("select coalesce(max(version),0)+1 v from screening_rule_versions where org_id=$1 and rule_id=$2", [p.orgId, id])).rows[0].v);
      await c.query("insert into screening_rule_versions(org_id,rule_id,version,rule,state,author) values($1,$2,$3,$4,'DRAFT',$5)", [p.orgId, id, version, JSON.stringify(rule), p.userId]);
      await audit(c, p.orgId, p.userId, "SCREENING_RULE_DRAFTED", "screening_rule", id, { version });
      return { ruleId: id, version, state: "DRAFT" };
    });
  }
  async function decide(p: Principal, i: { ruleId?: unknown; version?: unknown; note?: unknown }, to: "APPROVED" | "REJECTED") {
    requirePermission(p, "radiology.safety.rule.approve"); const id = ruleId(i.ruleId); const version = Number(i.version);
    if (!Number.isInteger(version) || version < 1) throw bad("version must be a positive integer");
    const note = typeof i.note === "string" ? i.note.trim().slice(0, 500) : "";
    if (to === "REJECTED" && !note) throw new DomainError("REASON_REQUIRED", "a rejection needs a reason");
    // the approver is a credentialed clinician: role, verified credential, unexpired licence
    if (p.clinicalRole !== "RADIOLOGIST" && p.clinicalRole !== "SCREENING_CLINICIAN") throw new DomainError("NOT_A_CLINICIAN", "screening rules are approved by a radiologist or a screening clinician");
    return db.tenant(p.orgId, async (c) => {
      // S12: the credential register decides, never the token (ADR-029 / KA-13)
      const cred = await credentialStanding(c, p.orgId, p.userId, "screening-rule-approval", d.now());
      if (cred.credentialStatus !== "VERIFIED") throw new DomainError("CREDENTIAL_NOT_VERIFIED", "the approver's credential is not verified in the centre's register");
      if (!cred.licenceExpiresAt || Date.parse(cred.licenceExpiresAt) <= Date.parse(d.now())) throw new DomainError("LICENCE_EXPIRED", "the approver's licence is expired or unknown");
      await gate(c, p.orgId); await c.query("select pg_advisory_xact_lock(hashtext($1))", [`rules:${p.orgId}:${id}`]);
      const r = (await c.query("select * from screening_rule_versions where org_id=$1 and rule_id=$2 and version=$3 for update", [p.orgId, id, version])).rows[0];
      if (!r) throw new DomainError("NOT_FOUND", "rule version");
      // the decision itself is the shared maker-checker engine; the clinical qualification of the checker was verified above and decides `qualified`
      const verdict = makerChecker.decideMakerChecker({ state: r.state as string, makerId: r.author as string }, { id: p.userId, qualified: true }, "DRAFT");
      if (!verdict.ok) throw verdict.code === "NOT_PENDING" ? new DomainError("INVALID_TRANSITION", `only a draft is decided (this one is ${r.state})`) : new DomainError("SELF_APPROVAL_FORBIDDEN", "the author cannot approve or reject their own rule (maker-checker)");
      await c.query("update screening_rule_versions set state=$4, approver=$5, approver_role=$6, decided_at=$7, note=$8 where org_id=$1 and rule_id=$2 and version=$3", [p.orgId, id, version, to, p.userId, p.clinicalRole, d.now(), note || null]);
      if (to === "APPROVED") await c.query("update screening_rule_versions set state='RETIRED' where org_id=$1 and rule_id=$2 and state='APPROVED' and version<>$3", [p.orgId, id, version]); // the newest approved version wins
      await audit(c, p.orgId, p.userId, to === "APPROVED" ? "SCREENING_RULE_APPROVED" : "SCREENING_RULE_REJECTED", "screening_rule", id, { version, author: r.author });
      return { ruleId: id, version, state: to };
    });
  }
  async function retireScreeningRule(p: Principal, i: { ruleId?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.safety.rule.approve"); const id = ruleId(i.ruleId);
    if (typeof i.reason !== "string" || i.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "retiring a safety rule needs a reason");
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const r = await c.query("update screening_rule_versions set state='RETIRED', note=$3 where org_id=$1 and rule_id=$2 and state='APPROVED' returning version", [p.orgId, id, i.reason]);
      if (!r.rowCount) throw new DomainError("NOT_FOUND", "no approved version of this rule");
      await audit(c, p.orgId, p.userId, "SCREENING_RULE_RETIRED", "screening_rule", id, { version: r.rows[0].version, reason: i.reason });
      return { ruleId: id, state: "RETIRED" };
    });
  }
  async function listScreeningRules(p: Principal) {
    canRead(p);
    return db.tenant(p.orgId, async (c) => ({ policy: (await flagOn(c, p.orgId, FLAG_RULE_APPROVAL)) ? "APPROVED_VERSIONS_ONLY" : "CONFIGURATION", versions: (await c.query("select rule_id, version, rule, state, author, authored_at, approver, approver_role, decided_at, note from screening_rule_versions order by rule_id, version")).rows }));
  }
  return { draftScreeningRule, approveScreeningRule: (p: Principal, i: any) => decide(p, i, "APPROVED"), rejectScreeningRule: (p: Principal, i: any) => decide(p, i, "REJECTED"), retireScreeningRule, listScreeningRules };
}
