#!/usr/bin/env node
// Fail-closed launch block at the DEPLOY boundary, independent of product flags.
// Run as the FIRST step of every workflow job that can change a deployed environment, BEFORE credentials.
//
//   node launch-guard.mjs --target <id> --repo <name> [--sha <sha>] [--resources "a b c"] [--manifest <path|url>] [--policy <path>]
//
// Exit 0 = allowed. Exit 1 = refused. Exit 2 = usage or internal error (also a refusal).
//   * target in testTargets, repo matches, every resource names kx-test and none names prod/live/pilot -> allowed.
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

export async function decide({ target, repo, sha, resources = [], manifestSrc, policy, now, env = {} }) {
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
  const res = await decide({
    target: arg('--target', argv), repo: arg('--repo', argv), sha: arg('--sha', argv),
    resources: (arg('--resources', argv) ?? '').split(/\s+/).filter(Boolean),
    manifestSrc: arg('--manifest', argv) ?? policy.manifestUrl, policy, now: arg('--now', argv), env,
  }).catch((e) => ({ allowed: false, reasons: [`guard error: ${e.message}`], notes: [] }));
  const head = res.allowed ? 'LAUNCH BLOCK: allowed' : 'LAUNCH BLOCK: REFUSED';
  console.log(`${head} [${res.mode ?? 'n/a'}] target=${arg('--target', argv)} repo=${arg('--repo', argv)}`);
  for (const r of res.reasons) console.log(`  - ${r}`);
  for (const n of res.notes ?? []) console.log(`  note: ${n}`);
  if (!res.allowed) console.log('  This deployment path is closed until all gates G01-G20 are a current PASS and the founder approves this exact candidate.');
  return res.allowed ? 0 : 1;
}
// Entry-point check on REAL paths: when the bundle sits under a symlinked directory (macOS /var -> /private/var, a symlinked workspace) the plain path compare
// was false, main() never ran and the process exited 0 with no output, i.e. the guard silently allowed. Unresolvable paths count as "is the entry" (fail closed).
const isEntry = (() => {
  if (!process.argv[1]) return false;
  try { return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)); } catch { return true; }
})();
if (isEntry) main().then((c) => process.exit(c));
