'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fence = require('./review-fence');
const global = require('./review-global-reconciliation');

test('global review fence uses deterministic bounded shards and rejects malformed revisions', () => {
  const db = { doc: (path) => ({ path }) };
  const first = fence.globalRef(db, 'product_01').path;
  assert.equal(first, fence.globalRef(db, 'product_01').path);
  assert.match(first, /^reviewGlobalEvidenceFences\/(?:[0-9]|1[0-5])$/);
  assert.equal(fence.globalRefs(db).length, 16);
  const snapshots = Array.from({ length: 16 }, () => ({ exists: false }));
  assert.deepEqual(fence.vector(snapshots), Array(16).fill(0));
  assert.throws(() => fence.vector(snapshots.slice(1)));
  snapshots[1] = { exists: true, get: (key) => ({ schemaVersion: 1,
    revision: Number.MAX_SAFE_INTEGER + 1 })[key] };
  assert.throws(() => fence.vector(snapshots));
});

test('global checkpoint rejects missing ownership and malformed scan state', () => {
  const state = { schemaVersion: 1, state: 'SCANNING', runId: 'test_run_01',
    version: 1, phase: 'PRODUCTS', cursor: null, activeProductId: null,
    products: 0, scanned: 0, fenceVector: Array(16).fill(0) };
  assert.doesNotThrow(() => global.validate(state, 'test_run_01'));
  for (const invalid of [
    { ...state, runId: 'another_run' }, { ...state, state: 'VERIFIED_AS_OF' },
    { ...state, fenceVector: [0] }, { ...state, scanned: -1 },
    { ...state, activeProductId: 'bad/path' },
  ]) assert.throws(() => global.validate(invalid, 'test_run_01'));
});
