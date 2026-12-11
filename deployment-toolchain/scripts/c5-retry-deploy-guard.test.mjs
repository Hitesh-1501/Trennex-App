import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { BASELINE, validateInventory, assertScopedChange } from './c5-retry-deploy-guard.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const reviewed = JSON.parse(readFileSync(join(root, 'deployment-toolchain',
  'c5-reviewed-manifest.json'), 'utf8'));
const trigger = 'refreshInventoryAvailability';
const entry = (id) => ({ id, project: 'trennex-staging-ebbeb',
  region: 'asia-south1', codebase: 'default', platform: 'gcfv2', state: 'ACTIVE',
  hash: `reviewed-${id}`, runtime: 'nodejs22', runServiceId: id,
  serviceAccount: 'runtime@example.test',
  ...(id === trigger ? { eventTrigger: {
    retry: true, eventType: 'google.cloud.firestore.document.v1.written',
    region: 'nam5', eventFilters: { database: '(default)', namespace: '(default)' },
    eventFilterPathPatterns: { document: 'inventory/{variantId}' },
  }, runServiceId: 'refreshinventoryavailability',
  serviceAccount: '1022979690987-compute@developer.gserviceaccount.com' } : {}) });
const report = (names) => ({ status: 'success', result: names.map(entry) });
const snapshot = () => ({ project: 'trennex-staging-ebbeb',
  baseline: BASELINE.map((id) => {
    const item = entry(id);
    return { id, hash: item.hash, runtime: item.runtime,
      runServiceId: item.runServiceId, serviceAccount: item.serviceAccount };
  }) });

test('only reviewed C4, scoped retry or full C5 inventory is permitted before deploy', () => {
  const before = validateInventory(report(BASELINE), reviewed, 'before');
  assert.equal(before.triggerPresent, false);
  const after = validateInventory(report([...BASELINE, trigger]), reviewed, 'after');
  assert.equal(after.triggerPresent, true);
  assertScopedChange(snapshot(), after);
  const recovery = validateInventory(report([...BASELINE, trigger]), reviewed, 'before');
  assert.equal(recovery.triggerPresent, true);
  assert.equal(recovery.fullyDeployed, false);
  assert.equal(recovery.functions.length, 23);
  assert.equal(validateInventory(report(reviewed.exports), reviewed, 'final').functions.length, 36);
  const redeploy = validateInventory(report(reviewed.exports), reviewed, 'before');
  assert.equal(redeploy.fullyDeployed, true);
  assert.equal(redeploy.triggerPresent, true);
  const fullSnapshot = { project: 'trennex-staging-ebbeb',
    baseline: redeploy.functions.map((item) => ({ id: item.id, hash: item.hash,
      runtime: item.runtime, runServiceId: item.runServiceId,
      serviceAccount: item.serviceAccount })) };
  assertScopedChange(fullSnapshot,
    validateInventory(report(reviewed.exports), reviewed, 'after'));
  const drifted = report(reviewed.exports);
  drifted.result.find((item) => item.id === 'saveAdminProduct').hash = 'unexpected';
  assert.throws(() => assertScopedChange(fullSnapshot,
    validateInventory(drifted, reviewed, 'after')), /changed an existing function/);
  assert.throws(() => validateInventory(report(reviewed.exports.slice(1)),
    reviewed, 'before'), /full C5 baseline/);
  assert.throws(() => validateInventory(report([...reviewed.exports, 'unknownAdmin']),
    reviewed, 'before'), /full C5 baseline/);
  assert.throws(() => validateInventory(report(BASELINE), reviewed, 'after'), /missing/);
  assert.throws(() => validateInventory(report([...BASELINE, 'unknownAdmin']),
    reviewed, 'before'), /reviewed C4/);
  assert.throws(() => validateInventory(report(BASELINE.slice(1)),
    reviewed, 'before'), /reviewed C4/);
  assert.throws(() => validateInventory(report([...BASELINE, trigger, 'extra']),
    reviewed, 'before'), /reviewed C4/);
  assert.throws(() => validateInventory(report([...BASELINE, trigger, trigger]),
    reviewed, 'before'), /Duplicate/);
  assert.throws(() => validateInventory(report([...BASELINE, trigger]),
    reviewed, 'final'), /36 reviewed exports/);
});

test('project, region, state, codebase, hash and retry drift fail closed', () => {
  const names = [...BASELINE, trigger];
  for (const changed of [
    { project: 'production' }, { region: 'us-central1' },
    { codebase: 'other' }, { platform: 'gcfv1' },
    { state: 'DEPLOY_IN_PROGRESS' }, { hash: '' }, { runtime: 'nodejs20' },
  ]) {
    const value = report(names);
    Object.assign(value.result[0], changed);
    assert.throws(() => validateInventory(value, reviewed, 'after'));
  }
  const noRetry = report(names);
  noRetry.result.at(-1).eventTrigger.retry = false;
  assert.throws(() => validateInventory(noRetry, reviewed, 'after'), /retry policy/);
  const wrongPath = report(reviewed.exports);
  wrongPath.result.find((item) => item.id === trigger)
    .eventTrigger.eventFilterPathPatterns.document = 'inventory/{otherId}';
  assert.throws(() => validateInventory(wrongPath, reviewed, 'before'), /trigger or retry policy/);
  const wrongIdentity = report(reviewed.exports);
  wrongIdentity.result.find((item) => item.id === trigger).serviceAccount = 'other@example.test';
  assert.throws(() => validateInventory(wrongIdentity, reviewed, 'before'), /trigger or retry policy/);
  for (const malformed of [null, {}, { status: 'error', result: [] },
    { status: 'success', result: {} }]) {
    assert.throws(() => validateInventory(malformed, reviewed, 'before'));
  }
  assert.throws(() => validateInventory(report(BASELINE),
    { ...reviewed, exports: ['wrong'] }, 'before'), /Reviewed C5/);
});

test('scoped opt-in cannot silently change or delete an existing function', () => {
  const after = validateInventory(report([...BASELINE, trigger]), reviewed, 'after');
  const changed = structuredClone(after);
  changed.functions[0].hash = 'unexpected-revision';
  assert.throws(() => assertScopedChange(snapshot(), changed), /changed an existing function/);
  assert.throws(() => assertScopedChange({ ...snapshot(), baseline: [] }, after),
    /snapshot/);
  assert.throws(() => assertScopedChange(null, after), /snapshot/);
});

test('pinned Firebase CLI requires force only for first retry opt-in; selector is scoped', async () => {
  const require = createRequire(new URL('../package.json', import.meta.url));
  const prompts = require('firebase-tools/lib/deploy/functions/prompts');
  const helper = require('firebase-tools/lib/deploy/functions/functionsDeployHelper');
  const backend = require('firebase-tools/lib/deploy/functions/backend');
  const planner = require('firebase-tools/lib/deploy/functions/release/planner');
  const want = { endpoints: { 'asia-south1': {
    [trigger]: { id: trigger, region: 'asia-south1', platform: 'gcfv2',
      eventTrigger: { retry: true, eventType: 'google.cloud.firestore.document.v1.written' } },
  } } };
  await assert.rejects(prompts.promptForFailurePolicies({ nonInteractive: true },
    want, { endpoints: {} }), /Pass the --force option/);
  await prompts.promptForFailurePolicies({ nonInteractive: true, force: true },
    want, { endpoints: {} });
  await prompts.promptForFailurePolicies({ nonInteractive: true }, want, want);
  const filters = helper.getEndpointFilters({ only: `functions:${trigger}` },
    [{ codebase: 'default' }]);
  assert.deepEqual(reviewed.exports.filter((id) => helper.endpointMatchesAnyFilter(
    { id, codebase: 'default' }, filters)), [trigger]);
  const selectedWant = backend.matchingBackend(backend.of(...reviewed.exports.map(entry)),
    (item) => helper.endpointMatchesAnyFilter(item, filters));
  const selectedHave = backend.matchingBackend(backend.of(...BASELINE.map(entry)),
    (item) => backend.hasEndpoint(selectedWant)(item)
      || helper.endpointMatchesAnyFilter(item, filters));
  const plan = planner.calculateChangesets(selectedWant.endpoints['asia-south1'],
    selectedHave.endpoints['asia-south1'] ?? {}, (item) => item.region, false);
  assert.deepEqual(Object.values(plan).flatMap((group) => group.endpointsToDelete), []);
  assert.deepEqual(Object.values(plan).flatMap((group) => group.endpointsToCreate)
    .map((item) => item.id), [trigger]);
  assert.equal(await prompts.promptForFunctionDeletion([entry(BASELINE[0])],
    { nonInteractive: true, force: true }), true);
});

test('workflow permits force only on the guarded single-function step', () => {
  const workflow = readFileSync(join(root, '.github', 'workflows',
    'deploy-staging.yml'), 'utf8');
  const forceLines = workflow.split(/\r?\n/).filter((line) => line.includes('--force'));
  assert.equal(forceLines.length, 1);
  assert.match(forceLines[0], /--only functions:refreshInventoryAvailability --non-interactive --force/);
  assert.match(workflow, /id: retry_guard/);
  assert.match(workflow, /steps\.retry_guard\.outputs\.needs_retry_creation == 'true'/);
  assert.match(workflow, /c5-retry-deploy-guard\.mjs before/);
  assert.match(workflow, /c5-retry-deploy-guard\.mjs after/);
  assert.match(workflow, /c5-retry-deploy-guard\.mjs final/);
  assert.match(workflow, /c5-artifact\.mjs --live-indexes before/);
  assert.match(workflow, /c5-artifact\.mjs --live-indexes after/);
  assert.match(workflow, /--only functions,firestore,storage --non-interactive/);
  assert.match(workflow, /Audit Functions lockfile/);
  assert.match(workflow, /Audit deployment lockfile/);
  assert.match(workflow, /environment: staging/);
  assert.match(workflow, /confirm_project == 'trennex-staging-ebbeb'/);
});
