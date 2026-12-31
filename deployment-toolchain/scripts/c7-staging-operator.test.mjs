import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertStagingIdentity, parseArgs } from './c7-staging-identity.mjs';
import { validateOperation, uncertainOperationRecord } from './c7-staging-metrics.mjs';
import { validateMode } from './c7-staging-admission.mjs';

const sha = 'a'.repeat(40);
const args = { project: 'trennex-staging-ebbeb', releaseSha: sha, runId: 'review_run_01' };
const env = { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/master',
  GITHUB_SHA: sha, GITHUB_REPOSITORY: 'Hitesh-1501/Trennex-App',
  GCLOUD_PROJECT: 'trennex-staging-ebbeb' };

test('staging operator rejects every wrong project and emulator environment', () => {
  assert.doesNotThrow(() => assertStagingIdentity({ ...args, env }));
  for (const bad of [
    { ...args, project: 'trennex-ebbeb', env },
    { ...args, project: 'demo-trennex', env },
    { ...args, env: { ...env, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' } },
    { ...args, env: { ...env, GITHUB_REF: 'refs/heads/codex/development' } },
    { ...args, env: { ...env, GITHUB_SHA: 'b'.repeat(40) } },
    { ...args, env: { ...env, GITHUB_ACTIONS: undefined } },
  ]) assert.throws(() => assertStagingIdentity(bad));
});

test('operator accepts exact arguments and bounded modes only', () => {
  assert.deepEqual(parseArgs(['--mode', 'preflight', '--project', args.project,
    '--release-sha', sha, '--run-id', args.runId]), { mode: 'preflight', ...args });
  assert.throws(() => parseArgs(['--mode', 'preflight']));
  assert.doesNotThrow(() => validateMode('initialize-closed'));
  assert.throws(() => validateMode('set-any-document'));
  assert.doesNotThrow(() => validateOperation({ mode: 'scan', generation: 'g1',
    pages: 10, operationId: 'operation_01' }));
  assert.throws(() => validateOperation({ mode: 'scan', generation: 'g1',
    pages: 11, operationId: 'operation_01' }));
  assert.throws(() => validateOperation({ mode: 'finish', generation: 'g1',
    pages: 1, operationId: 'operation_01' }));
  assert.throws(() => validateOperation({ mode: 'activate', generation: 'g1',
    pages: 1, operationId: 'operation_01', barrierEvidence: 'reviewed_barrier_evidence' }));
});

test('incomplete C7 staging workflow jobs remain disabled', () => {
  for (const filename of ['deploy-c7-staging.yml', 'c7-staging-metrics.yml']) {
    const workflow = readFileSync(new URL(`../../.github/workflows/${filename}`, import.meta.url), 'utf8');
    assert.match(workflow, /\n  (?:staging|operator):\n(?:[^\n]*\n){0,4}    if: false\n/);
  }
  const deploy = readFileSync(new URL('../../.github/workflows/deploy-c7-staging.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(deploy, /firebase\.js deploy|--only functions/);
});

test('started metric operations stay unconfirmed after ambiguous failures', () => {
  assert.deepEqual(uncertainOperationRecord(Error('CHECKPOINT_VERSION_CONFLICT')),
    { state: 'UNCONFIRMED', code: 'CHECKPOINT_VERSION_CONFLICT' });
  assert.deepEqual(uncertainOperationRecord(Error('network response lost')),
    { state: 'UNCONFIRMED', code: 'METRIC_OPERATION_UNCONFIRMED' });
});
