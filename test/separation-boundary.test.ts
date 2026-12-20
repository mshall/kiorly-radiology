// DS-2 STEP 2 boundary check for kiorly-radiology: runs scripts/separation-boundary.mjs and its negative fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
// @ts-expect-error - plain .mjs script has no declaration file
import { scanText } from '../scripts/separation-boundary.mjs';

const ROOT = resolve(import.meta.dirname, '..');

test('the repository passes the separation boundary check', () => {
  const out = execFileSync(process.execPath, [resolve(ROOT, 'scripts/separation-boundary.mjs')], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /separation-boundary: OK/);
});

test('the check rejects cross-zone imports, escaping relative imports and runtime host literals', () => {
  assert.deepEqual(scanText('apps/api/src/x.ts', "import { X } from '@kiorly/marketplace-api';"), ["apps/api/src/x.ts: imports another zone/repository package: @kiorly/marketplace-api"]);
  const esc = '../'.repeat(4) + 'outside/thing';
  assert.match(scanText('apps/api/src/x.ts', `import x from '${esc}';`).join('\n'), /escapes the repository/);
  assert.match(scanText('apps/api/src/x.ts', "const u = 'https://app.kiorly.com/x';").join('\n'), /hard-coded host literal/);
});

test('the check ignores tests and comments (existing fixtures stay legal)', () => {
  assert.deepEqual(scanText('apps/api/src/x.spec.ts', "const u = 'https://app.kiorly.com'; import '@kiorly/marketplace-api';"), []);
  assert.deepEqual(scanText('apps/api/src/x.ts', "// https://app.kiorly.com in a comment\nconst a = 1;"), []);
});
