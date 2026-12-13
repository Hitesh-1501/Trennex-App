import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classifyLegacyCouponResult } from './inspect-legacy-coupon-results.mjs';

const operationId = '961e3919-3661-400e-8c52-530b25223d2c';
const result = { kind: 'MARKETING_COUPON_MUTATION', actorUid: 'admin',
  grantVersion: 2, requestHash: 'hash',
  response: { coupon: { id: 'cpn_1' }, code: `TN${'A'.repeat(32)}` } };
const audit = { kind: 'MARKETING_COUPON_MUTATION', action: 'CREATE', operationId,
  actorUid: 'admin', grantVersion: 2, requestHash: 'hash',
  targetType: 'coupon', targetId: 'cpn_1' };

test('historical scanner identifies only matched plaintext create results', () => {
  assert.equal(classifyLegacyCouponResult(operationId, result, audit),
    'verified-legacy-plaintext');
  assert.equal(classifyLegacyCouponResult(operationId,
    { ...result, response: { coupon: { id: 'cpn_1' } } }, audit),
  'not-plaintext-coupon');
  assert.equal(classifyLegacyCouponResult(operationId, result,
    { ...audit, grantVersion: 3 }), 'requires-review');
  assert.equal(classifyLegacyCouponResult(operationId, result,
    { ...audit, action: 'UPDATE' }), 'requires-review');
  assert.equal(classifyLegacyCouponResult(operationId, result, null), 'requires-review');
  assert.equal(classifyLegacyCouponResult(operationId,
    { ...result, response: { ...result.response, code: 'not-a-coupon' } }, audit),
  'requires-review');
});

test('historical scanner refuses apply and non-staging targets before authentication', () => {
  for (const args of [
    ['--project', 'trennex-staging-ebbeb', '--apply'],
    ['--project', 'production', '--dry-run'],
  ]) {
    const run = spawnSync(process.execPath,
      [fileURLToPath(new URL('./inspect-legacy-coupon-results.mjs', import.meta.url)), ...args],
      { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /no data was changed/);
  }
});
