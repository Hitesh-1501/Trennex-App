import test from 'node:test';
import assert from 'node:assert/strict';
import { assertFreshConfig, assertFreshExecution, FRESH_PROJECT }
  from './c7-fresh-identity.mjs';

const args = { project: FRESH_PROJECT, releaseSha: 'a'.repeat(40), runId: 'review_run_01' };
const env = { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/master',
  GITHUB_SHA: args.releaseSha, GITHUB_REPOSITORY: 'Hitesh-1501/Trennex-App',
  GCLOUD_PROJECT: FRESH_PROJECT };

test('fresh identity is a reviewed allowlist and exact master SHA', () => {
  assert.equal(assertFreshConfig().projectId, FRESH_PROJECT);
  assert.doesNotThrow(() => assertFreshExecution(args, env));
  for (const project of ['trennex-staging-ebbeb', 'trennex-ebbeb',
    'demo-trennex', 'random-project'])
    assert.throws(() => assertFreshExecution({ ...args, project }, env));
  assert.throws(() => assertFreshExecution({ ...args, releaseSha: 'b'.repeat(40) }, env));
  assert.throws(() => assertFreshExecution(args,
    { ...env, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }));
  assert.throws(() => assertFreshExecution(args,
    { ...env, GCLOUD_PROJECT: 'trennex-staging-ebbeb' }));
});
