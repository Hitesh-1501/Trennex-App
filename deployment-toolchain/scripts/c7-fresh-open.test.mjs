import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const workflow = readFileSync(new URL('../../.github/workflows/open-c7-fresh-staging.yml',
  import.meta.url), 'utf8');

test('opening has a separate default-disabled repository gate, protection and no deployment step', () => {
  assert.match(workflow, /^    if: \$\{\{ vars\.C7_OPEN_ENABLED == 'true' \}\}$/m);
  assert.doesNotMatch(workflow, /^    if: false$/m);
  assert.match(workflow, /environment: c7-staging-open/);
  assert.match(workflow, /group: firebase-staging-deploy/);
  assert.match(workflow, /c7-fresh-open\.mjs/);
  assert.doesNotMatch(workflow, /firebase\.js deploy/);
});

test('opening CLI refuses local or emulator execution before accessing Firebase', () => {
  const command = spawnSync(process.execPath,
    [fileURLToPath(new URL('./c7-fresh-open.mjs', import.meta.url)),
      '--project', 'trennex-c7-staging', '--release-sha', 'a'.repeat(40),
      '--run-id', 'fresh_demo_run_01'],
    { encoding: 'utf8', env: { ...process.env, GCLOUD_PROJECT: 'demo-trennex',
      C7_OPERATION_ID: 'fresh_open_01', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' } });
  assert.equal(command.status, 1);
  assert.match(command.stderr, /C7_FRESH_EXECUTION_DENIED/);
});
