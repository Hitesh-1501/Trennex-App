import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { observed, compare } from './c7-artifact.mjs';
import { observed as observeC6 } from './c6-artifact.mjs';

const reviewed = JSON.parse(readFileSync(new URL('../c7-source-manifest.json', import.meta.url)));
const copy = (value) => structuredClone(value);

test('reviewed C7 source has exact inventory, endpoint types, schedule and secret bindings', async () => {
  const current = await observed();
  compare(current, reviewed);
  assert.equal(Object.keys(current.functions).length, 88);
  assert.equal(Object.values(current.functions).filter((item) => item.kind === 'callable').length, 86);
  assert.equal(current.indexes.length, 48);
  assert.equal(current.fieldOverrides.length, 5);
  assert.equal(current.fieldOverrides.filter((item) => item.ttl === true).length, 1);
  assert.equal(current.functions.processOrderMetricContributions.endpoint.scheduleTrigger.schedule,
    'every 5 minutes');
  for (const name of ['listAdminOrders', 'listAdminOrderEvents', 'listAdminReviews']) {
    assert.deepEqual(current.functions[name].endpoint.secretEnvironmentVariables,
      [{ key: 'ORDER_CURSOR_HMAC_KEY' }]);
  }
});

test('unexpected or missing functions, endpoint drift and secret drift fail closed', async () => {
  const current = await observed();
  for (const mutate of [
    (item) => { item.functions.unreviewed = copy(item.functions.createOrder); },
    (item) => { delete item.functions.createOrder; },
    (item) => { delete item.functions.getCustomerOrderReviewEligibility; },
    (item) => { item.functions.getCustomerOrderReviewEligibility.endpoint.timeoutSeconds = 60; },
    (item) => { item.functions.createOrder.endpoint.region = ['us-central1']; },
    (item) => { item.functions.listAdminOrders.endpoint.secretEnvironmentVariables = []; },
    (item) => { item.functions.listAdminReviews.endpoint.secretEnvironmentVariables = []; },
    (item) => { item.functions.processOrderMetricContributions.endpoint.scheduleTrigger.schedule = 'every 1 minutes'; },
    (item) => { item.functions.processOrderMetricContributions.endpoint.maxInstances = 10; },
    (item) => { item.functions.refreshInventoryAvailability.endpoint.eventTrigger.retry = false; },
  ]) {
    const altered = copy(current);
    mutate(altered);
    assert.throws(() => compare(altered, reviewed), /C7 reviewed source manifest/);
  }
});

test('unexpected indexes, TTL drift, source drift and baseline drift fail closed', async () => {
  const current = await observed();
  for (const mutate of [
    (item) => { item.indexes.push(copy(item.indexes[0])); },
    (item) => { item.indexes[0].collectionGroup = 'unreviewed'; },
    (item) => { item.fieldOverrides[1].ttl = true; },
    (item) => { item.files['functions/index.js'] = '0'.repeat(64); },
    (item) => { item.files['functions/unreviewed.js'] = '0'.repeat(64); },
    (item) => { item.c6BaselineSha256 = '0'.repeat(64); },
  ]) {
    const altered = copy(current);
    mutate(altered);
    assert.throws(() => compare(altered, reviewed), /C7 reviewed source manifest/);
  }
});

test('old C6 source guard rejects C7 source and C7 guard has no deployment mode', async () => {
  await assert.rejects(observeC6(), /C6 index inventory differs/);
  const run = spawnSync(process.execPath,
    [fileURLToPath(new URL('./c7-artifact.mjs', import.meta.url)), '--live-functions', 'after'],
    { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /source validation only/);
});
