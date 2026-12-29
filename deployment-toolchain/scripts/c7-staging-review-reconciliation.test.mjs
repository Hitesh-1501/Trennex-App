import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRequest, validateBarrier } from './c7-staging-review-reconciliation.mjs';

const args = { mode: 'start', project: 'trennex-staging-ebbeb',
  releaseSha: 'a'.repeat(40) };
const gate = { state: 'CLOSED', releaseSha: args.releaseSha, revision: 3 };

test('review operator accepts only bounded operations and exact products', () => {
  validateRequest(args, 'product_1');
  validateRequest({ ...args, mode: 'step' }, 'product_1');
  validateRequest({ ...args, mode: 'global-start' }, undefined);
  validateRequest({ ...args, mode: 'global-step' }, undefined);
  assert.throws(() => validateRequest({ ...args, mode: 'global-start' }, 'product_1'));
  assert.throws(() => validateRequest({ ...args, mode: 'repair' }, 'product_1'));
  assert.throws(() => validateRequest(args, 'products/other'));
});

test('review operator requires the exact closed release barrier', () => {
  validateBarrier(gate, args);
  for (const changed of [
    { ...gate, state: 'OPEN' },
    { ...gate, releaseSha: 'b'.repeat(40) },
  ]) assert.throws(() => validateBarrier(changed, args));
  assert.throws(() => validateBarrier({ ...gate, revision: 0 }, args));
});
