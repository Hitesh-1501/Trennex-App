'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { descriptors, inspectLegacy, backfillProposal } = require('./legacy-media-inspect');
const { legacyAssetId, approvedReference } = require('./legacy-media-inspect');
const { validateManifest } = require('./legacy-media-backfill');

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

test('reviewed manifest rejects identity collisions and incorrect project', () => {
  const entry = { assetId: legacyAssetId('categories/a', 'icon'),
    sourcePath: 'categories/a', field: 'icon', storagePath: 'catalog/categories/a.png',
    url: 'https://firebasestorage.googleapis.com/v0/b/staging/o/catalog%2Fcategories%2Fa.png?alt=media',
    altText: 'A', sortOrder: 1, referenceHash: 'a'.repeat(64),
    generation: '123', sha256: 'b'.repeat(64), contentType: 'image/png',
    byteLength: 10, width: 1, height: 1 };
  const manifest = { schemaVersion: 1, projectId: 'demo-trennex', entries: [entry] };
  assert.equal(validateManifest(manifest, 'demo-trennex').size, 1);
  assert.throws(() => validateManifest(manifest, 'trennex-staging-ebbeb'));
  assert.throws(() => validateManifest({ ...manifest, entries: [entry, entry] }));
  assert.equal(approvedReference({ storagePath: entry.storagePath,
    url: entry.url, altText: 'A' }, { name: 'staging' }, entry.storagePath), true);
  assert.equal(approvedReference({ url: 'https://example.invalid/', altText: 'A' },
    { name: 'staging' }, entry.storagePath), false);
});
