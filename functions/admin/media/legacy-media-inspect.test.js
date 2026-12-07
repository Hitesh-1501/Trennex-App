'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { descriptors, inspectLegacy, backfillProposal } = require('./legacy-media-inspect');

test('legacy inspection uses only recognized catalog descriptor fields', () => {
  assert.deepEqual(descriptors('categories', { icon: { storagePath: 'catalog/categories/a.png' },
    privateKey: 'secret' }).map(([field]) => field), ['icon']);
  assert.deepEqual(descriptors('products', { thumbnail: null, images: Array(30).fill(null) })
    .map(([field]) => field).at(-1), 'images.19');
});

test('legacy inspection rejects unbounded or unknown source requests before reads', async () => {
  const db = { collection() { throw Error('unexpected read'); } };
  await assert.rejects(inspectLegacy(db, null, { source: 'orders' }), /Invalid bounded/);
  await assert.rejects(inspectLegacy(db, null, { source: 'products', limit: 100 }),
    /Invalid bounded/);
});

test('backfill proposal fails closed on incomplete inspection or unknown media', () => {
  assert.throws(() => backfillProposal({ dryRun: true, records: [], nextCursor: 'more' }));
  assert.equal(backfillProposal({ dryRun: true, nextCursor: null,
    records: [{ status: 'MISSING_OBJECT' }] }).ready, false);
  assert.throws(() => backfillProposal({ dryRun: true, nextCursor: null,
    records: [{ status: 'UNREGISTERED', sourcePath: 'categories/a', field: 'icon' }] }));
});
