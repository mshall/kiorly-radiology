#!/usr/bin/env node
// Evidence builder for the routine-LIVE class (founder directive 25 Dec 2026). Part of the guard bundle (synced to scripts/launch-block/).
// It reads GitHub (read-only, through `gh api`) and git, and writes the evidence file that launch-guard.mjs checks. It sets nothing, deploys nothing and
// never reads or writes G20, the launch manifest or founderApproval.
//
//   node live-evidence.mjs collect --target live:<p> --repo <name> --sha <40hex> --base-sha <40hex> --window-ref <text> --test-run-id <n>
//        --previous-artifact <id> --out <file> [--policy <path>] [--git-dir <product checkout>] [--rollout all-at-once|progressive]
//        [--flag-changes "a,b"] [--classes "a,b"] [--rollback-automatic true|false] [--test-environment kx-test|staging]
//   node live-evidence.mjs attach-restore-point --evidence <file> --restore-point <file>
//   node live-evidence.mjs check-migrations --dir <migrations dir> --base <sha> --head <sha> [--git-dir <checkout>]
import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const HEX40 = /^[0-9a-f]{40}$/;

// ---- additive-migration analysis (pure) -------------------------------------------------------------------------------------------------------------
// A routine LIVE release may only ADD migration files that add structure. Anything that removes, renames, retypes, rewrites or deletes data (or edits a
// migration that already exists) is not additive and stays founder-gated. There is no allow-comment or override: a false positive is resolved by a
// reviewed, governed change, never by a marker in the file.
const stripSql = (sql) => String(sql)
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/--[^\n]*/g, ' ')
  .replace(/'(?:[^']|'')*'/g, "''")      // string literals can mention DROP or DELETE in seed text
  .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, '$$$$') // dollar-quoted bodies: kept opaque, but see FUNCTION_BODY below
  .replace(/\s+/g, ' ');
const DESTRUCTIVE = [
  [/\bDROP\s+(TABLE|COLUMN|SCHEMA|DATABASE|TYPE|VIEW|MATERIALIZED\s+VIEW|FUNCTION|PROCEDURE|SEQUENCE|CONSTRAINT|EXTENSION|POLICY|ROLE|USER|DOMAIN|ENUM|TRIGGER)\b/i, 'DROP'],
  [/\bTRUNCATE\b/i, 'TRUNCATE'],
  [/\bALTER\s+TABLE\b[^;]*\bDROP\b(?!\s+(DEFAULT|NOT\s+NULL|IDENTITY\b))/i, 'ALTER TABLE ... DROP'],
  [/\bALTER\s+(TABLE|TYPE)\b[^;]*\bRENAME\b/i, 'RENAME'],
  [/\bALTER\s+TYPE\b[^;]*\bRENAME\s+VALUE\b/i, 'RENAME VALUE'],
  [/\bALTER\s+COLUMN\b[^;]*\b(SET\s+DATA\s+)?TYPE\b/i, 'ALTER COLUMN TYPE'],
  [/\bALTER\s+COLUMN\b[^;]*\bSET\s+NOT\s+NULL\b/i, 'SET NOT NULL'],
];
const REWRITING = [
  [/\bDELETE\s+FROM\b/i, 'DELETE FROM'],
  [/\bUPDATE\s+("?[\w.]+"?)\s+SET\b/i, 'UPDATE ... SET'],
  [/\bON\s+CONFLICT\b[^;]*\bDO\s+UPDATE\b/i, 'INSERT ... ON CONFLICT DO UPDATE'],
  [/\bMERGE\s+INTO\b/i, 'MERGE'],
  [/\bCOPY\b[^;]*\bFROM\b/i, 'COPY FROM'],
  [/\bALTER\s+TABLE\b[^;]*\bADD\s+COLUMN\b[^;]*\bGENERATED\b[^;]*\bSTORED\b/i, 'stored generated column (table rewrite)'],
];
const FUNCTION_BODY = /\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g;
function scanStatements(sql) {
  const found = { destructive: [], dataRewriting: [] };
  // statements are split on ; after masking; DO blocks and function bodies are scanned too (a DO block can DELETE)
  const bodies = [...String(sql).matchAll(FUNCTION_BODY)].map((m) => m[0]);
  const texts = [stripSql(sql), ...bodies.map((b) => stripSql(b.replace(/^\$[A-Za-z_]*\$|\$[A-Za-z_]*\$$/g, '')))];
  for (const t of texts) for (const stmt of t.split(';')) {
    const s = stmt.trim(); if (!s) continue;
    for (const [re, label] of DESTRUCTIVE) if (re.test(s)) found.destructive.push(label);
    // a NOT NULL column without a DEFAULT cannot be added to a table that has rows, and an older application version cannot write it
    if (/\bALTER\s+TABLE\b/i.test(s)) for (const seg of s.split(/,(?![^()]*\))/)) if (/\bADD\s+COLUMN\b/i.test(seg) && /\bNOT\s+NULL\b/i.test(seg) && !/\bDEFAULT\b/i.test(seg) && !/\bGENERATED\b/i.test(seg)) found.destructive.push('ADD COLUMN NOT NULL without DEFAULT');
    for (const [re, label] of REWRITING) if (re.test(s)) found.dataRewriting.push(label);
  }
  return found;
}
// changes: [{ path, status: 'A'|'M'|'D'|'R', sql? }] for files under the migrations directory between the deployed base and the release head.
export function analyzeMigrations(changes) {
  const out = { destructive: [], dataRewriting: [], modifiedExisting: [], added: [] };
  for (const c of changes) {
    if (c.status !== 'A') { out.modifiedExisting.push(`${c.status} ${c.path}`); continue; } // an existing migration was edited, deleted or renamed
    out.added.push(c.path);
    if (!/\.sql$/i.test(c.path)) continue; // a non-SQL file next to the migrations (lock file, README) is not evaluated
    const f = scanStatements(c.sql ?? '');
    for (const l of new Set(f.destructive)) out.destructive.push(`${c.path}: ${l}`);
    for (const l of new Set(f.dataRewriting)) out.dataRewriting.push(`${c.path}: ${l}`);
  }
  out.additiveOnly = out.destructive.length === 0 && out.dataRewriting.length === 0 && out.modifiedExisting.length === 0;
  return out;
}

// ---- collectors ---------------------------------------------------------------------------------------------------------------------------------------
function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || '').trim().split('\n')[0]}`);
  return r.stdout;
}
export function migrationChanges({ dir, base, head, cwd, run = git }) {
  const lines = run(['diff', '--name-status', '--no-renames', `${base}..${head}`, '--', dir], cwd).split('\n').filter(Boolean);
  return lines.map((l) => {
    const [status, ...rest] = l.split('\t'); const path = rest.join('\t');
    return { status: status[0], path, sql: status[0] === 'A' && /\.sql$/i.test(path) ? run(['show', `${head}:${path}`], cwd) : undefined };
  });
}
export function ghApi(path) {
  const r = spawnSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`gh api ${path} failed`);
  return JSON.parse(r.stdout);
}

// api(path) -> parsed JSON. Injected so tests never touch the network.
export function collect({ target, repo, sha, baseSha, windowRef, testRunId, previousArtifact, policy, api = ghApi, changes, rolloutMode = 'all-at-once', flagChanges = [], classes = [], rollbackAutomatic = true, rollbackDocExists, testEnvironment = 'kx-test', now = new Date().toISOString() }) {
  const t = policy.liveTargets?.[target];
  if (!t) throw new Error(`${target} is not a registered LIVE target`);
  const evidence = { schema: 'kiorly-live-evidence/1', collectedAtUtc: now, target, repo, sha, window: { ref: windowRef }, scope: { classes, flagValueChanges: flagChanges, publicActivation: false, publicRegistryPublish: false, destructive: false, dataBackfill: false, ahC2Cutover: false, privilegedAccessChange: false, newSpend: false }, rollout: { mode: rolloutMode } };
  // CI: every required check of this exact sha (paginated by the API default of 100; the aggregate gate is a single check)
  const runs = api(`repos/mshall/${repo}/commits/${sha}/check-runs?per_page=100`);
  const best = new Map();
  for (const c of runs.check_runs ?? []) { const prev = best.get(c.name); if (!prev || Date.parse(c.completed_at ?? 0) > Date.parse(prev.completed_at ?? 0)) best.set(c.name, c); }
  const checks = t.requiredChecks.map((n) => ({ name: n, conclusion: best.get(n)?.status === 'completed' ? best.get(n).conclusion : (best.has(n) ? 'in_progress' : 'absent') }));
  evidence.ci = { sha, checks, allRequiredGreen: checks.every((c) => c.conclusion === 'success') };
  // TEST: the registered TEST deploy workflow, same head sha, success, and a smoke step that ran and passed
  const run = api(`repos/mshall/${repo}/actions/runs/${testRunId}`);
  const jobs = api(`repos/mshall/${repo}/actions/runs/${testRunId}/jobs?per_page=100`);
  const smokeSteps = (jobs.jobs ?? []).flatMap((j) => (j.steps ?? []).filter((s) => /smoke/i.test(s.name)));
  evidence.test = { sha: run.head_sha, runId: String(run.id ?? testRunId), environment: testEnvironment, workflowPath: String(run.path ?? '').split('@')[0], conclusion: run.conclusion ?? run.status, smokePassed: smokeSteps.length > 0 && smokeSteps.every((s) => s.conclusion === 'success'), verifiedAtUtc: run.updated_at ?? run.run_started_at };
  // migrations
  const m = analyzeMigrations(changes ?? []);
  evidence.migrations = { checked: t.migrationsDir === null ? true : Array.isArray(changes), sha, baseSha, dir: t.migrationsDir, destructive: m.destructive, dataRewriting: m.dataRewriting, modifiedExisting: m.modifiedExisting, additiveOnly: m.additiveOnly, added: m.added };
  evidence.rollback = { doc: t.rollbackDoc, docExists: rollbackDocExists === true, previousArtifact, needsDataRewrite: false, automatic: rollbackAutomatic === true };
  return evidence;
}

export function attachRestorePoint(evidence, restorePoint) {
  return { ...evidence, restorePoint: { id: restorePoint.id, kind: restorePoint.kind, takenAtUtc: restorePoint.takenAtUtc, restoreCheck: restorePoint.restoreCheck } };
}

// ---- CLI ---------------------------------------------------------------------------------------------------------------------------------------------
const arg = (n, a) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
const list = (v) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
export function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  try {
    if (cmd === 'check-migrations') {
      const cwd = arg('--git-dir', argv) ?? process.cwd(); const base = arg('--base', argv), head = arg('--head', argv), dir = arg('--dir', argv);
      if (!HEX40.test(base ?? '') || !HEX40.test(head ?? '') || !dir) { console.error('need --dir, --base and --head as 40-hex shas'); return 2; }
      const r = analyzeMigrations(migrationChanges({ dir, base, head, cwd }));
      console.log(JSON.stringify(r, null, 2)); return r.additiveOnly ? 0 : 1;
    }
    if (cmd === 'attach-restore-point') {
      const evFile = arg('--evidence', argv), rpFile = arg('--restore-point', argv);
      const ev = JSON.parse(readFileSync(evFile, 'utf8')), rp = JSON.parse(readFileSync(rpFile, 'utf8'));
      writeFileSync(evFile, JSON.stringify(attachRestorePoint(ev, rp), null, 2)); return 0;
    }
    if (cmd === 'collect') {
      const policy = JSON.parse(readFileSync(resolve(arg('--policy', argv) ?? join(HERE, 'guard-policy.json')), 'utf8'));
      const target = arg('--target', argv), repo = arg('--repo', argv), sha = arg('--sha', argv), baseSha = arg('--base-sha', argv), cwd = arg('--git-dir', argv) ?? process.cwd();
      if (!HEX40.test(sha ?? '') || !HEX40.test(baseSha ?? '')) { console.error('need --sha and --base-sha as 40-hex shas'); return 2; }
      const t = policy.liveTargets?.[target];
      if (!t) { console.error(`${target} is not a registered LIVE target (policy liveTargets); refusing`); return 1; }
      const changes = t.migrationsDir ? migrationChanges({ dir: t.migrationsDir, base: baseSha, head: sha, cwd }) : [];
      const ev = collect({
        target, repo, sha, baseSha, windowRef: arg('--window-ref', argv), testRunId: arg('--test-run-id', argv), previousArtifact: arg('--previous-artifact', argv), policy, changes,
        rolloutMode: arg('--rollout', argv) ?? 'all-at-once', flagChanges: list(arg('--flag-changes', argv)), classes: list(arg('--classes', argv)),
        rollbackAutomatic: (arg('--rollback-automatic', argv) ?? 'true') === 'true', testEnvironment: arg('--test-environment', argv) ?? 'kx-test',
        rollbackDocExists: existsSync(join(cwd, t.rollbackDoc)),
      });
      writeFileSync(resolve(arg('--out', argv)), JSON.stringify(ev, null, 2)); console.log(`live evidence written for ${target} @ ${sha.slice(0, 8)}`); return 0;
    }
    console.error('usage: collect | attach-restore-point | check-migrations'); return 2;
  } catch (e) { console.error(`live-evidence: ${e.message}`); return 2; }
}
const isEntry = (() => { if (!process.argv[1]) return false; try { return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)); } catch { return true; } })();
if (isEntry) process.exit(main());
