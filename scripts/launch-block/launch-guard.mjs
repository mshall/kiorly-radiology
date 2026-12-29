#!/usr/bin/env node
// Fail-closed launch block at the DEPLOY boundary, independent of product flags.
// Run as the FIRST step of every workflow job that can change a deployed environment, BEFORE credentials.
//
//   node launch-guard.mjs --target <id> --repo <name> [--sha <sha>] [--resources "a b c"] [--manifest <path|url>] [--policy <path>]
//        LIVE class only: [--evidence <file>] [--phase preflight|predeploy] [--classes "a,b"]
//
// Exit 0 = allowed. Exit 1 = refused. Exit 2 = usage or internal error (also a refusal).
//   * target in testTargets, repo matches, every resource names kx-test and none names prod/live/pilot -> allowed.
//   * target in liveTargets (routine-LIVE class, id starts with "live:") -> allowed only with complete evidence (see decideLive). This path NEVER reads the
//     launch manifest, G01-G20, the evaluator or founderApproval, and it refuses every blocked class (G20, launch approval, public activation, MFA-gated or
//     LAUNCH_LOCKED flags, flag activation, public registry publish, destructive operations, data backfills, AH-C2 cutover, privileged access, new spend).
//   * anything else (unknown, gated, malformed) -> allowed only when the evaluator says ELIGIBLE_FOR_FOUNDER_REVIEW AND the
//     manifest carries a matching, unexpired founder approval for this exact target, repo and sha. Otherwise refused.
// There is no override flag or environment variable. LAUNCH_GUARD_* variables are ignored and reported.
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate, VERDICT_ELIGIBLE } from './launch-eval.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (n, a) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };

async function loadManifest(src) {
  if (/^https:\/\//.test(src)) {
    const res = await fetch(src, { signal: AbortSignal.timeout(20_000), redirect: 'error' });
    if (!res.ok) throw new Error(`manifest fetch HTTP ${res.status}`);
    return JSON.parse(await res.text());
  }
  if (!existsSync(src)) throw new Error('manifest not found');
  return JSON.parse(readFileSync(src, 'utf8'));
}

const HEX40 = /^[0-9a-f]{40}$/;
const norm = (c) => String(c).trim().toLowerCase().replace(/[\s_]+/g, '-');
const asTime = (v) => { const t = Date.parse(v); return Number.isFinite(t) ? t : NaN; };

// Policy self-check for the routine-LIVE class. Returns a list of problems (empty = valid). Used by decideLive (fail closed on a bad registration) and by tests.
export function validateLivePolicy(policy) {
  const out = [];
  const rules = policy.liveRules, targets = policy.liveTargets ?? {};
  if (!rules || typeof rules !== 'object') return Object.keys(targets).length ? ['liveTargets present without liveRules'] : [];
  const prefix = rules.targetPrefix;
  if (typeof prefix !== 'string' || !prefix) out.push('liveRules.targetPrefix missing');
  if (typeof rules.liveResourceDeny !== 'string') out.push('liveRules.liveResourceDeny missing');
  for (const k of ['maxRestorePointAgeMinutes', 'maxTestEvidenceAgeHours']) if (!(rules[k] > 0)) out.push(`liveRules.${k} must be positive`);
  if (!Array.isArray(rules.testEnvironments) || !rules.testEnvironments.length) out.push('liveRules.testEnvironments missing');
  for (const need of ['g20', 'launch-approval', 'founder-approval', 'public-activation', 'mfa-gated-flag', 'launch-locked-flag', 'flag-activation', 'public-registry-publish', 'destructive-operation', 'data-backfill', 'ah-c2-cutover']) {
    if (!rules.blockedClasses || !(need in rules.blockedClasses)) out.push(`liveRules.blockedClasses must keep "${need}"`);
  }
  for (const [id, t] of Object.entries(targets)) {
    if (prefix && !id.startsWith(prefix)) out.push(`${id}: LIVE target ids must start with ${prefix}`);
    if (id in (policy.testTargets ?? {}) || id in (policy.gatedTargets ?? {})) out.push(`${id}: already a TEST or gated target`);
    if (!Array.isArray(t.repos) || !t.repos.length) out.push(`${id}: repos missing`);
    if (typeof t.resourceAllow !== 'string' || !t.resourceAllow) out.push(`${id}: resourceAllow (explicit LIVE resources) missing`);
    else {
      try {
        const re = new RegExp(t.resourceAllow);
        if (re.test('kx-test') || re.test('kiorly-clinics-management-demo')) out.push(`${id}: resourceAllow matches a TEST or demo resource`);
      } catch { out.push(`${id}: resourceAllow is not a valid regex`); }
    }
    if (typeof t.testWorkflowPath !== 'string' || !/^\.github\/workflows\/[^/]+\.ya?ml$/.test(t.testWorkflowPath)) out.push(`${id}: testWorkflowPath missing or not a workflow path`);
    if (typeof t.rollbackDoc !== 'string' || !t.rollbackDoc) out.push(`${id}: rollbackDoc missing (no target is registered without a rollback path)`);
    if (typeof t.restorePointKind !== 'string' || !t.restorePointKind) out.push(`${id}: restorePointKind missing`);
    if (typeof t.automaticRollback !== 'boolean') out.push(`${id}: automaticRollback must be an explicit boolean`);
    if (typeof t.progressiveRollout !== 'boolean') out.push(`${id}: progressiveRollout must be an explicit boolean`);
    if (!Array.isArray(t.requiredChecks) || !t.requiredChecks.length) out.push(`${id}: requiredChecks missing`);
    if (!('migrationsDir' in t)) out.push(`${id}: migrationsDir must be present (null when the product has no database)`);
  }
  return out;
}

// Routine-LIVE decision. Deliberately takes NO manifest and never touches launch-manifest.json, the evaluator, G20 or founderApproval.
export function decideLive({ target, repo, sha, resources = [], evidence, phase = 'predeploy', classes = [], policy, now }) {
  const reasons = [];
  const rules = policy.liveRules, t = policy.liveTargets[target];
  const bad = validateLivePolicy(policy);
  if (bad.length) return { allowed: false, mode: 'LIVE_ROUTINE', reasons: bad.map((b) => `LIVE policy invalid: ${b}`) };
  if (!['preflight', 'predeploy'].includes(phase)) return { allowed: false, mode: 'LIVE_ROUTINE', reasons: [`unknown --phase ${phase}`] };
  if (!t.repos.includes(repo)) reasons.push(`repo ${repo} is not registered for LIVE target ${target}`);
  if (!HEX40.test(sha ?? '')) reasons.push('LIVE requires --sha as a full 40-hex commit id (exact head)');

  // blocked classes: declared on the command line AND declared inside the evidence scope
  const declared = [...classes, ...(Array.isArray(evidence?.scope?.classes) ? evidence.scope.classes : [])].map(norm).filter(Boolean);
  for (const c of declared) if (c in rules.blockedClasses) reasons.push(`blocked class "${c}": ${rules.blockedClasses[c]} (outside the routine-LIVE class)`);

  const allow = new RegExp(t.resourceAllow), deny = new RegExp(rules.liveResourceDeny, 'i');
  if (resources.length === 0) reasons.push('LIVE target requires --resources naming the exact LIVE resources');
  for (const r of resources) {
    if (deny.test(r)) reasons.push(`resource "${r}" looks like a TEST/demo/staging resource`);
    else if (!allow.test(r)) reasons.push(`resource "${r}" is not a registered LIVE resource of ${target}`);
  }

  // evidence (assembled by live-evidence.mjs from GitHub; the guard re-checks every field and trusts nothing it cannot cross-check)
  const e = evidence;
  if (!e || typeof e !== 'object') { reasons.push('LIVE evidence file missing or unreadable'); return { allowed: false, mode: 'LIVE_ROUTINE', reasons }; }
  const when = now ? Date.parse(now) : Date.now();
  if (e.target !== target) reasons.push('evidence is for a different target');
  if (e.repo !== repo) reasons.push('evidence is for a different repo');
  if (e.sha !== sha) reasons.push('evidence is for a different sha');
  if (!(typeof e.window?.ref === 'string' && e.window.ref.trim())) reasons.push('no coordinator window reference (window.ref) recorded');

  const ci = e.ci;
  if (!ci || ci.sha !== sha) reasons.push('no CI evidence for this exact sha');
  else {
    const have = new Map((ci.checks ?? []).map((c) => [c.name, c.conclusion]));
    for (const need of t.requiredChecks) if (have.get(need) !== 'success') reasons.push(`required check "${need}" is not success on this sha (${have.get(need) ?? 'absent'})`);
    if (ci.allRequiredGreen !== true) reasons.push('CI evidence does not state all required checks green');
  }

  const te = e.test;
  if (!te || te.sha !== sha) reasons.push('this sha is not verified on TEST (no TEST evidence for the exact sha)');
  else {
    if (!rules.testEnvironments.includes(te.environment)) reasons.push(`TEST evidence environment "${te.environment}" is not an accepted TEST environment`);
    if (te.workflowPath !== t.testWorkflowPath) reasons.push('TEST evidence does not come from the registered TEST deploy workflow');
    if (te.conclusion !== 'success') reasons.push(`TEST deploy run conclusion is ${te.conclusion}`);
    if (te.smokePassed !== true) reasons.push('TEST smoke evidence missing or not passed');
    if (!te.runId) reasons.push('TEST evidence has no run id');
    const at = asTime(te.verifiedAtUtc);
    if (!Number.isFinite(at) || at > when + 60_000) reasons.push('TEST evidence timestamp missing or in the future');
    else if (when - at > rules.maxTestEvidenceAgeHours * 3_600_000) reasons.push(`TEST evidence is older than ${rules.maxTestEvidenceAgeHours} h`);
  }

  const m = e.migrations;
  if (!m || m.checked !== true) reasons.push('additive-migration check was not run');
  else {
    if (m.sha !== sha) reasons.push('migration check is for a different sha');
    if ((m.dir ?? null) !== t.migrationsDir) reasons.push('migration check covered a different directory than the registered one');
    if (!HEX40.test(m.baseSha ?? '')) reasons.push('migration check has no base sha (the currently deployed LIVE sha)');
    for (const k of ['destructive', 'dataRewriting', 'modifiedExisting']) {
      if (!Array.isArray(m[k])) reasons.push(`migration check field ${k} missing`);
      else if (m[k].length) reasons.push(`migration check found ${k}: ${m[k].slice(0, 3).join(', ')}${m[k].length > 3 ? ' ...' : ''} (not additive; founder-gated)`);
    }
    if (m.additiveOnly !== true) reasons.push('migration check does not state additiveOnly');
  }

  const rb = e.rollback;
  if (!rb || rb.doc !== t.rollbackDoc) reasons.push('rollback document is not the one registered for this target');
  else {
    if (rb.docExists !== true) reasons.push('registered rollback document does not exist at this sha');
    if (!rb.previousArtifact) reasons.push('no previous artifact recorded to roll back to');
    if (rb.needsDataRewrite !== false) reasons.push('rollback must not need a data rewrite');
    if (t.automaticRollback && rb.automatic !== true) reasons.push('target registers automatic rollback but the release does not provide it');
  }

  const sc = e.scope;
  if (!sc || typeof sc !== 'object') reasons.push('release scope not declared');
  else {
    if (!Array.isArray(sc.flagValueChanges) || sc.flagValueChanges.length) reasons.push(`a routine LIVE release changes no flag value (declared: ${JSON.stringify(sc.flagValueChanges)}); flags ship default OFF and are changed in the Control Center`);
    for (const k of ['publicActivation', 'publicRegistryPublish', 'destructive', 'dataBackfill', 'ahC2Cutover', 'privilegedAccessChange', 'newSpend']) if (sc[k] !== false) reasons.push(`scope.${k} must be explicitly false`);
  }

  const ro = e.rollout;
  if (!ro || !['all-at-once', 'progressive'].includes(ro.mode)) reasons.push('rollout mode not declared');
  else if (t.progressiveRollout && ro.mode !== 'progressive') reasons.push('this target supports progressive rollout, so progressive is mandatory');

  if (phase === 'predeploy') {
    const rp = e.restorePoint;
    if (!rp || !rp.id) reasons.push('no restore point recorded immediately before the deploy');
    else {
      if (rp.kind !== t.restorePointKind) reasons.push(`restore point kind "${rp.kind}" is not the registered "${t.restorePointKind}"`);
      const taken = asTime(rp.takenAtUtc), chk = asTime(rp.restoreCheck?.checkedAtUtc);
      if (rp.restoreCheck?.passed !== true) reasons.push('restore check did not pass');
      if (!Number.isFinite(taken) || taken > when + 60_000) reasons.push('restore point time missing or in the future');
      else if (when - taken > rules.maxRestorePointAgeMinutes * 60_000) reasons.push(`restore point is older than ${rules.maxRestorePointAgeMinutes} min (must be taken immediately before)`);
      if (!Number.isFinite(chk) || (Number.isFinite(taken) && chk < taken)) reasons.push('restore check time missing or before the restore point');
    }
  }
  return reasons.length
    ? { allowed: false, mode: 'LIVE_ROUTINE', reasons }
    : { allowed: true, mode: 'LIVE_ROUTINE', reasons: [`${target} ${phase}: exact-SHA CI green, same SHA verified on TEST, additive migrations, rollback documented${phase === 'predeploy' ? ', fresh restore point with passed restore check' : ''}; G20 and founder approval were not consulted`] };
}

export async function decide({ target, repo, sha, resources = [], manifestSrc, policy, now, env = {}, evidence, phase, classes = [] }) {
  const reasons = [];
  const notes = [];
  for (const k of Object.keys(env)) if (k.startsWith('LAUNCH_GUARD_')) notes.push(`${k} is ignored: the guard has no override`);
  if (!target || !repo) return { allowed: false, reasons: ['missing --target or --repo'], notes };

  const t = policy.testTargets[target];
  if (t) {
    const allow = new RegExp(policy.testResourceAllow), deny = new RegExp(policy.resourceDeny, 'i');
    if (!t.repos.includes(repo)) reasons.push(`repo ${repo} is not registered for TEST target ${target}`);
    if (resources.length === 0) reasons.push('TEST target requires --resources naming the exact deployment resources');
    for (const r of resources) {
      if (deny.test(r)) reasons.push(`resource "${r}" looks like production/live/pilot`);
      else if (!allow.test(r)) reasons.push(`resource "${r}" is not a kx-test resource`);
    }
    if (reasons.length === 0) return { allowed: true, mode: 'TEST_ALLOW_LIST', reasons: [`${target} is an allow-listed TEST target`], notes };
    return { allowed: false, mode: 'TEST_ALLOW_LIST', reasons, notes };
  }

  // routine-LIVE class: own rules, never the manifest
  if (policy.liveTargets && Object.hasOwn(policy.liveTargets, target) && !Object.hasOwn(policy.gatedTargets ?? {}, target)) {
    return { ...decideLive({ target, repo, sha, resources, evidence, phase, classes, policy, now }), notes };
  }

  // gated or unknown target
  if (!(target in policy.gatedTargets)) notes.push(`unknown target ${target} treated as gated`);
  let manifest;
  try { manifest = await loadManifest(manifestSrc); } catch (e) { return { allowed: false, mode: 'GATED', reasons: [`launch manifest unavailable: ${e.message}`], notes }; }
  const report = evaluate(manifest, { now });
  if (report.verdict !== VERDICT_ELIGIBLE) {
    return { allowed: false, mode: 'GATED', reasons: [`release evaluator verdict ${report.verdict} (${JSON.stringify(report.summary)})`], notes, verdict: report.verdict };
  }
  const a = manifest.founderApproval;
  const when = now ? new Date(now) : new Date();
  if (!a.approved) reasons.push('no founder approval recorded');
  if (a.candidateId !== manifest.candidate.id) reasons.push('founder approval is for a different candidate');
  if (!Array.isArray(a.targets) || !a.targets.includes(target)) reasons.push(`founder approval does not name target ${target}`);
  if (!a.expiresAtUtc || new Date(a.expiresAtUtc) <= when) reasons.push('founder approval missing expiry or expired');
  if (!sha || a.repoShas?.[repo] !== sha || manifest.candidate.repos[repo]?.sha !== sha) reasons.push(`sha ${String(sha).slice(0, 8)} is not the approved candidate sha for ${repo}`);
  return reasons.length ? { allowed: false, mode: 'GATED', reasons, notes, verdict: report.verdict } : { allowed: true, mode: 'GATED_APPROVED', reasons: ['evaluator eligible and founder approval matches target, repo and sha'], notes, verdict: report.verdict };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let policy;
  try { policy = JSON.parse(readFileSync(resolve(arg('--policy', argv) ?? join(HERE, 'guard-policy.json')), 'utf8')); }
  catch (e) { console.error(`LAUNCH BLOCK: policy unreadable (${e.message}); refusing`); return 2; }
  let evidence;
  const evPath = arg('--evidence', argv);
  if (evPath) { try { evidence = JSON.parse(readFileSync(resolve(evPath), 'utf8')); } catch { evidence = undefined; } }
  const res = await decide({
    evidence, phase: arg('--phase', argv) ?? 'predeploy', classes: (arg('--classes', argv) ?? '').split(',').map((x) => x.trim()).filter(Boolean),
    target: arg('--target', argv), repo: arg('--repo', argv), sha: arg('--sha', argv),
    resources: (arg('--resources', argv) ?? '').split(/\s+/).filter(Boolean),
    manifestSrc: arg('--manifest', argv) ?? policy.manifestUrl, policy, now: arg('--now', argv), env,
  }).catch((e) => ({ allowed: false, reasons: [`guard error: ${e.message}`], notes: [] }));
  const head = res.allowed ? 'LAUNCH BLOCK: allowed' : 'LAUNCH BLOCK: REFUSED';
  console.log(`${head} [${res.mode ?? 'n/a'}] target=${arg('--target', argv)} repo=${arg('--repo', argv)}`);
  for (const r of res.reasons) console.log(`  - ${r}`);
  for (const n of res.notes ?? []) console.log(`  note: ${n}`);
  if (!res.allowed && res.mode === 'LIVE_ROUTINE') console.log('  Routine LIVE needs every evidence item above. G20 and the founder launch approval are neither read nor a substitute.');
  else if (!res.allowed) console.log('  This deployment path is closed until all gates G01-G20 are a current PASS and the founder approves this exact candidate.');
  return res.allowed ? 0 : 1;
}
// Entry-point check on REAL paths: when the bundle sits under a symlinked directory (macOS /var -> /private/var, a symlinked workspace) the plain path compare
// was false, main() never ran and the process exited 0 with no output, i.e. the guard silently allowed. Unresolvable paths count as "is the entry" (fail closed).
const isEntry = (() => {
  if (!process.argv[1]) return false;
  try { return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)); } catch { return true; }
})();
if (isEntry) main().then((c) => process.exit(c));
