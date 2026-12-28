import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRequest, validateBarrier } from './c7-staging-review-reconciliation.mjs';

const args = { mode: 'start', project: 'trennex-staging-ebbeb',
  releaseSha: 'a'.repeat(40) };
const gate = { state: 'CLOSED', releaseSha: args.releaseSha, revision: 3 };
const attestation = (data) => ({ exists: true, get: (key) => data[key] });
const valid = { schemaVersion: 1, project: args.project,
  releaseSha: args.releaseSha, gateRevision: 3, verified: true };

test('review operator accepts only bounded operations and exact products', () => {
  validateRequest(args, 'product_1');
  validateRequest({ ...args, mode: 'step' }, 'product_1');
  assert.throws(() => validateRequest({ ...args, mode: 'repair' }, 'product_1'));
  assert.throws(() => validateRequest(args, 'products/other'));
});

test('review operator requires the exact closed release barrier', () => {
  validateBarrier(gate, attestation(valid), args);
  for (const changed of [
    { ...gate, state: 'OPEN' }, { ...gate, revision: 4 },
    { ...gate, releaseSha: 'b'.repeat(40) },
  ]) assert.throws(() => validateBarrier(changed, attestation(valid), args));
  for (const changed of [
    { ...valid, project: 'demo-trennex' }, { ...valid, verified: false },
    { ...valid, gateRevision: 2 },
  ]) assert.throws(() => validateBarrier(gate, attestation(changed), args));
});
