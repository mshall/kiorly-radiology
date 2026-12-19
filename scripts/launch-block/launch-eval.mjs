#!/usr/bin/env node
// Independent release evaluator for the Kiorly launch manifest (V20 section 15, gate G20).
//
// Zero dependencies. It NEVER promotes, deploys or writes anything. It re-derives every gate status
// from the evidence and ignores a declared PASS that the evidence does not support.
//
// Verdicts: ELIGIBLE_FOR_FOUNDER_REVIEW (exit 0) only when all 20 mandatory gates are a CURRENT PASS;
//           NO_GO (exit 1) for anything else; INVALID_MANIFEST (exit 2) for unreadable/ill-formed input.
// Founder approval is a separate act and is never produced here.
//
// Usage: node launch-eval.mjs [--manifest path] [--now ISO] [--check-remote] [--remote-heads file.json] [--json] [--quiet]
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const VERDICT_ELIGIBLE = 'ELIGIBLE_FOR_FOUNDER_REVIEW';
export const VERDICT_NO_GO = 'NO_GO';
export const VERDICT_INVALID = 'INVALID_MANIFEST';
export const MANDATORY = Array.from({ length: 20 }, (_, i) => `G${String(i + 1).padStart(2, '0')}`);
const HERE = dirname(fileURLToPath(import.meta.url));

// ---- minimal JSON-schema subset validator (type, const, enum, pattern, required, properties, additionalProperties,
//      items, minItems, minLength, minimum, minProperties, $ref to #/$defs). Enough for launch-manifest.schema.json.
export function validateSchema(value, schema, root = schema, path = '$') {
  const errors = [];
  const s = schema.$ref ? resolveRef(schema.$ref, root) : schema;
  const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
  if ('const' in s && value !== s.const) errors.push(`${path}: must equal ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.includes(value)) errors.push(`${path}: must be one of ${s.enum.join('|')}`);
  if (s.type) {
    const allowed = Array.isArray(s.type) ? s.type : [s.type];
    const t = typeOf(value);
    const ok = allowed.some((a) => a === t || (a === 'number' && t === 'integer') || (a === 'object' && t === 'object'));
    if (!ok) return [...errors, `${path}: expected ${allowed.join('|')}, got ${t}`];
  }
  if (typeof value === 'string') {
    if (s.pattern && !new RegExp(s.pattern).test(value)) errors.push(`${path}: does not match ${s.pattern}`);
    if (s.minLength && value.length < s.minLength) errors.push(`${path}: shorter than ${s.minLength}`);
  }
  if (typeof value === 'number' && s.minimum !== undefined && value < s.minimum) errors.push(`${path}: below ${s.minimum}`);
  if (Array.isArray(value)) {
    if (s.minItems && value.length < s.minItems) errors.push(`${path}: fewer than ${s.minItems} items`);
    if (s.items) value.forEach((v, i) => errors.push(...validateSchema(v, s.items, root, `${path}[${i}]`)));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (s.minProperties && Object.keys(value).length < s.minProperties) errors.push(`${path}: fewer than ${s.minProperties} properties`);
    for (const k of s.required ?? []) if (!(k in value)) errors.push(`${path}: missing required "${k}"`);
    for (const [k, v] of Object.entries(value)) {
      if (s.properties?.[k]) errors.push(...validateSchema(v, s.properties[k], root, `${path}.${k}`));
      else if (s.additionalProperties === false) errors.push(`${path}: unexpected property "${k}"`);
      else if (s.additionalProperties && typeof s.additionalProperties === 'object') errors.push(...validateSchema(v, s.additionalProperties, root, `${path}.${k}`));
    }
  }
  return errors;
}
function resolveRef(ref, root) {
  if (!ref.startsWith('#/')) throw new Error(`unsupported $ref ${ref}`);
  return ref.slice(2).split('/').reduce((o, k) => o?.[k], root);
}

const sha256Equal = (a, b) => a !== null && a !== undefined && a === b;

// ---- core evaluation
export function evaluate(manifest, opts = {}) {
  const now = opts.now ? new Date(opts.now) : new Date();
  const remoteHeads = opts.remoteHeads ?? null;
  const schemaPath = opts.schemaPath ?? join(HERE, 'launch-manifest.schema.json');
  const report = { verdict: VERDICT_NO_GO, exitCode: 1, promotes: false, evaluatedAtUtc: now.toISOString(), candidateId: null, candidateIssues: [], gates: [], summary: {} };

  let schemaErrors;
  try { schemaErrors = validateSchema(manifest, JSON.parse(readFileSync(schemaPath, 'utf8'))); } catch (e) { schemaErrors = [`schema unreadable: ${e.message}`]; }
  if (schemaErrors.length) {
    return { ...report, verdict: VERDICT_INVALID, exitCode: 2, candidateIssues: schemaErrors.slice(0, 25) };
  }
  report.candidateId = manifest.candidate.id;
  const cand = manifest.candidate;
  const policy = manifest.evaluationPolicy;

  // candidate-level checks
  for (const g of MANDATORY) if (!policy.mandatoryGates.includes(g)) report.candidateIssues.push(`policy omits mandatory gate ${g}`);
  for (const [repo, v] of Object.entries(cand.repos)) {
    if (remoteHeads && remoteHeads[repo] && remoteHeads[repo] !== v.sha) {
      report.candidateIssues.push(`candidate sha for ${repo} is behind remote head (${v.sha.slice(0, 8)} vs ${String(remoteHeads[repo]).slice(0, 8)})`);
    }
  }
  const movedRepos = new Set(Object.entries(cand.repos).filter(([r, v]) => remoteHeads?.[r] && remoteHeads[r] !== v.sha).map(([r]) => r));

  const byId = new Map();
  for (const g of manifest.gates) {
    if (byId.has(g.id)) report.candidateIssues.push(`duplicate gate ${g.id}`);
    byId.set(g.id, g);
  }

  for (const id of MANDATORY) {
    const g = byId.get(id);
    if (!g) { report.gates.push({ id, declared: null, effective: 'NOT_RUN', reasons: ['gate missing from manifest'] }); continue; }
    report.gates.push(evaluateGate(g, cand, policy, now, movedRepos));
  }
  for (const id of byId.keys()) if (!MANDATORY.includes(id)) report.candidateIssues.push(`unknown gate ${id}`);

  const counts = { PASS: 0, FAIL: 0, BLOCKED: 0, STALE: 0, NOT_RUN: 0 };
  for (const r of report.gates) counts[r.effective] += 1;
  report.summary = { ...counts, mandatory: MANDATORY.length, declaredMismatches: report.gates.filter((r) => r.declared !== r.effective).length };

  const allPass = report.gates.length === MANDATORY.length && counts.PASS === MANDATORY.length;
  if (allPass && report.candidateIssues.length === 0) {
    report.verdict = VERDICT_ELIGIBLE; report.exitCode = 0;
  }
  return report;
}

function evaluateGate(g, cand, policy, now, movedRepos) {
  const out = { id: g.id, declared: g.status, effective: g.status, reasons: [] };
  const fail = (status, why) => { // keep the WORST of effective states: FAIL > BLOCKED > STALE > NOT_RUN
    const rank = { PASS: 0, NOT_RUN: 1, STALE: 2, BLOCKED: 3, FAIL: 4 };
    if (rank[status] > rank[out.effective]) out.effective = status;
    out.reasons.push(why);
  };
  if (g.status !== 'PASS') { out.reasons.push(`declared ${g.status}${g.blocker ? `: ${g.blocker}` : ''}`); return out; }

  const ev = g.evidence;
  if (!ev) { fail('NOT_RUN', 'declared PASS without evidence'); return out; }
  if (!g.command.trim()) fail('NOT_RUN', 'no executable command');
  if (!ev.artifactLink) fail('BLOCKED', 'no artifact link');
  if (g.blocker) fail('BLOCKED', 'PASS declared while a blocker is recorded');
  if (!sha256Equal(g.expected, g.actual)) fail('FAIL', `actual result differs from expected`);
  if (ev.skipped > 0) fail('FAIL', `${ev.skipped} skipped test(s)/step(s); skipped evidence does not count`);
  if (ev.mockOnly === true || ev.kind === 'MOCK') fail('BLOCKED', 'mock-only evidence cannot support a real-world claim');
  else if (!g.requiredEvidenceKinds.includes(ev.kind)) fail('BLOCKED', `evidence kind ${ev.kind} not accepted for this gate (needs ${g.requiredEvidenceKinds.join('|')})`);
  if (!g.allowedEnvironments.includes(ev.environment)) fail('FAIL', `evidence environment ${ev.environment} incompatible (allowed ${g.allowedEnvironments.join('|')})`);

  // reviewer independence
  if (g.reviewerRequired) {
    if (!g.reviewer) fail('BLOCKED', 'reviewer required but missing');
    else if (g.reviewer === g.owner) fail('BLOCKED', 'reviewer must differ from owner');
  }

  // staleness: SHA set, fingerprints, time
  for (const repo of g.applicableRepos) {
    const want = cand.repos[repo]?.sha;
    const have = ev.shaSet[repo];
    if (!want) fail('STALE', `candidate has no sha for applicable repo ${repo}`);
    else if (!have) fail('STALE', `evidence has no sha for ${repo}`);
    else if (have !== want) fail('STALE', `evidence sha for ${repo} differs from candidate`);
    if (movedRepos.has(repo)) fail('STALE', `remote head of ${repo} moved after the candidate was fixed`);
  }
  for (const k of g.dependsOn) {
    const want = cand.fingerprints[k];
    const have = ev.fingerprints[k];
    if (!want) fail('STALE', `candidate ${k} fingerprint not recorded; cannot prove evidence is current`);
    else if (have !== want) fail('STALE', `${k} fingerprint changed since evidence`);
  }
  const executed = new Date(ev.executedAtUtc), until = new Date(ev.validUntilUtc);
  if (executed > now) fail('FAIL', 'evidence timestamp is in the future');
  if (until <= now) fail('STALE', 'evidence expired (validUntilUtc passed)');
  if ((now - executed) / 3_600_000 > policy.maxEvidenceAgeHours) fail('STALE', `evidence older than ${policy.maxEvidenceAgeHours}h`);

  if (out.effective === 'PASS') out.reasons.push('current PASS');
  return out;
}

// ---- CLI
function arg(name, argv) { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; }
export function remoteHeadsFor(manifest) {
  const heads = {};
  for (const [repo, v] of Object.entries(manifest.candidate.repos)) {
    const r = spawnSync('git', ['ls-remote', `https://github.com/mshall/${repo}.git`, `refs/heads/${v.branch}`], { encoding: 'utf8', timeout: 30_000 });
    const m = r.status === 0 ? /^([0-9a-f]{40})\s/.exec(r.stdout) : null;
    if (m) heads[repo] = m[1];
  }
  return heads;
}
export function main(argv = process.argv.slice(2)) {
  const manifestPath = resolve(arg('--manifest', argv) ?? join(HERE, 'launch-manifest.json'));
  let manifest;
  try {
    if (!existsSync(manifestPath)) throw new Error('manifest not found');
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    console.error(`${VERDICT_INVALID}: ${e.message}`);
    return 2;
  }
  let remoteHeads = null;
  const headsFile = arg('--remote-heads', argv);
  if (headsFile) remoteHeads = JSON.parse(readFileSync(headsFile, 'utf8'));
  else if (argv.includes('--check-remote') && manifest?.candidate?.repos) remoteHeads = remoteHeadsFor(manifest);
  const report = evaluate(manifest, { now: arg('--now', argv), remoteHeads });
  if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else if (!argv.includes('--quiet')) {
    console.log(`launch evaluation for candidate ${report.candidateId ?? '?'} at ${report.evaluatedAtUtc}`);
    for (const g of report.gates) console.log(`  ${g.id}  ${g.effective.padEnd(8)} ${g.declared && g.declared !== g.effective ? `(declared ${g.declared}) ` : ''}${g.reasons[0] ?? ''}`);
    for (const i of report.candidateIssues) console.log(`  ! ${i}`);
    console.log(`summary: ${JSON.stringify(report.summary)}`);
    console.log(`VERDICT: ${report.verdict}${report.verdict === VERDICT_ELIGIBLE ? ' (founder approval is a separate act; this tool never promotes)' : ''}`);
  } else console.log(report.verdict);
  return report.exitCode;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
