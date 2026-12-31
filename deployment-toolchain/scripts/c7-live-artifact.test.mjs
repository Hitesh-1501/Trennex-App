import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateC7Functions, validateC7Indexes } from './c7-live-artifact.mjs';

const reviewed = JSON.parse(readFileSync(new URL('../c7-source-manifest.json', import.meta.url)));
const copy = (value) => structuredClone(value);
const functions = { status: 'success', result: Object.keys(reviewed.functions).map((id) => ({
  id, project: 'trennex-staging-ebbeb', region: 'asia-south1', platform: 'gcfv2',
  runtime: 'nodejs22', state: 'ACTIVE', hash: 'reviewed-hash',
})) };
const details = { project: 'trennex-staging-ebbeb', endpoints: reviewed.functions,
  cursorSecretBindings: ['listAdminOrders', 'listAdminOrderEvents', 'listAdminReviews'],
  scheduler: { schedule: 'every 5 minutes', maxInstances: 1, timeoutSeconds: 60 } };
const indexes = { status: 'success', result: {
  indexes: reviewed.indexes.map((item) => ({ ...item, state: 'READY',
    fields: item.fields.at(-1)?.fieldPath === '__name__' ? item.fields
      : [...item.fields, { fieldPath: '__name__',
        order: item.fields.at(-1)?.order ?? 'ASCENDING' }] })),
  fieldOverrides: reviewed.fieldOverrides,
} };

test('exact C7 live inventory and configuration pass', () => {
  assert.equal(validateC7Functions(functions, details), 88);
  assert.equal(validateC7Indexes(indexes), 48);
});

test('function, secret and schedule drift fail closed', () => {
  const missing = copy(functions);
  missing.result.pop();
  assert.throws(() => validateC7Functions(missing, details));
  const badSecret = copy(details);
  badSecret.cursorSecretBindings = [];
  assert.throws(() => validateC7Functions(functions, badSecret));
  const badSchedule = copy(details);
  badSchedule.scheduler.schedule = 'every 1 minutes';
  assert.throws(() => validateC7Functions(functions, badSchedule));
  assert.throws(() => validateC7Functions(functions, null));
});

test('index, readiness and override drift fail closed', () => {
  const missing = copy(indexes); missing.result.indexes.pop();
  assert.throws(() => validateC7Indexes(missing));
  const building = copy(indexes); building.result.indexes[0].state = 'CREATING';
  assert.throws(() => validateC7Indexes(building));
  const ttl = copy(indexes); ttl.result.fieldOverrides[0].ttl = false;
  assert.throws(() => validateC7Indexes(ttl));
});

test('operator supplied detail files cannot authorize post-release validation', () => {
  const run = spawnSync(process.execPath,
    [fileURLToPath(new URL('./c7-live-artifact.mjs', import.meta.url)), 'after'], {
      encoding: 'utf8', env: { ...process.env,
        C7_REVIEWED_LIVE_DETAILS_PATH: 'operator-provided.json',
        GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/master',
        GCLOUD_PROJECT: 'trennex-staging-ebbeb' },
    });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /C7_TRUSTED_LIVE_EVIDENCE_COLLECTOR_REQUIRED/);
});
