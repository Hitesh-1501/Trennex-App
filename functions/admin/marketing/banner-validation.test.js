'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('./banner-validation');
const { overlaps, eligible, publicHome } = require('./banner-repository');
const { Timestamp } = require('firebase-admin/firestore');

const base = { operationId: '12345678-1234-4123-8123-123456789abc', expectedRevision: 0,
  title: 'Copper hero', subtitle: '', mediaAssetId: 'med_0123456789abcdef01234567',
  altText: 'Copper collection', placement: 'HOME_HERO',
  destination: { type: 'DISPLAY_ONLY' }, sortOrder: 0,
  startAt: null, endAt: null };

test('banner inputs are exact, bounded and cannot carry navigation URLs', () => {
  assert.deepEqual(v.save(base).destination, { type: 'DISPLAY_ONLY' });
  assert.throws(() => v.save({ ...base, destination: { type: 'DISPLAY_ONLY', id: 'x' } }));
  assert.throws(() => v.save({ ...base, destination: { type: 'URL', id: 'https://example.com' } }));
  assert.throws(() => v.save({ ...base, extra: 'x' }));
  assert.throws(() => v.save({ ...base, startAt: '2026-12-12T00:00:00Z',
    endAt: '2026-12-12T00:00:00Z' }));
  assert.throws(() => v.save({ ...base, startAt: '2026-02-31T00:00:00Z' }));
  assert.throws(() => v.transition({ operationId: base.operationId, bannerId: 'x',
    expectedRevision: 1, active: 'true' }, true));
});

test('schedule overlap uses inclusive start and exclusive end', () => {
  const a = { startAt: Timestamp.fromMillis(100), endAt: Timestamp.fromMillis(200) };
  assert.equal(overlaps(a, { startAt: Timestamp.fromMillis(200), endAt: null }), false);
  assert.equal(overlaps(a, { startAt: Timestamp.fromMillis(199), endAt: null }), true);
});

test('public eligibility suppresses expired, future and archived media', async () => {
  const data = { schemaVersion: 2, status: 'PUBLISHED', active: true,
    placement: 'HOME_HERO', startAt: Timestamp.fromMillis(100),
    endAt: Timestamp.fromMillis(200), mediaAssetId: base.mediaAssetId,
    destination: { type: 'DISPLAY_ONLY' }, image: { url: 'https://example.com' } };
  const db = { doc: () => ({ get: async () => ({ exists: true,
    data: () => ({ status: 'ARCHIVED' }) }) }) };
  assert.equal(await eligible(db, 'bnr_1', data, 99), null);
  assert.equal(await eligible(db, 'bnr_1', data, 200), null);
  assert.equal(await eligible(db, 'bnr_1', data, 100), null);
});

test('public eligibility rechecks product destination and media path', async () => {
  const data = { schemaVersion: 2, title: 'Copper hero', subtitle: '',
    altText: 'Copper collection', sortOrder: 1,
    status: 'PUBLISHED', active: true, placement: 'HOME_HERO',
    mediaAssetId: base.mediaAssetId, destination: { type: 'PRODUCT', id: 'prd_test' },
    image: { storagePath: 'catalog/media/old/full.webp', url: 'https://example.test/image' } };
  const db = { doc: (path) => ({ get: async () => ({ exists: true,
    data: () => path.startsWith('mediaAssets/')
      ? { status: 'APPROVED', full: { storagePath: 'catalog/media/current/full.webp' },
        thumbnail: { storagePath: 'catalog/media/current/thumb.webp' } }
      : { status: 'ARCHIVED', availability: 'IN_STOCK' } }) }) };
  assert.equal(await eligible(db, 'bnr_test', data, 100), null);
  data.image.storagePath = 'catalog/media/current/full.webp';
  assert.equal(await eligible(db, 'bnr_test', data, 100), null);
});

test('public Home ordering is deterministic and capped at five across legacy and v2', async () => {
  const docs = Array.from({ length: 7 }, (_, i) => ({ id: `bnr_${i}`,
    data: () => ({ schemaVersion: 1, title: `Banner ${i}`,
      image: { storagePath: `catalog/banners/${i}.png`, url: 'https://example.com' },
      placement: 'HOME_HERO', active: true, sortOrder: i % 2,
      actionType: 'DISPLAY_ONLY' }) }));
  let calls = 0;
  const db = { collection: () => ({ where: () => ({ limit: () => ({ get: async () => {
    calls += 1; const subset = calls === 1 ? docs : [];
    return { size: subset.length, docs: subset };
  } }) }) }) };
  const result = await publicHome(db);
  assert.equal(result.banners.length, 5);
  assert.deepEqual(result.banners.map((item) => item.id),
    ['bnr_0', 'bnr_2', 'bnr_4', 'bnr_6', 'bnr_1']);
});

test('public Home prefers an approved v2 banner over the same legacy image and destination', async () => {
  const image = { storagePath: 'catalog/media/shared/full.webp', url: 'https://example.test/shared' };
  const legacy = { id: 'legacy', data: () => ({ schemaVersion: 1, title: 'Old', image,
    placement: 'HOME_HERO', active: true, sortOrder: 0, actionType: 'PRODUCT',
    actionValue: 'prd_test' }) };
  const modern = { id: 'modern', data: () => ({ schemaVersion: 2, title: 'New', subtitle: '',
    altText: 'New banner', mediaAssetId: 'med_test', image, placement: 'HOME_HERO',
    active: true, status: 'PUBLISHED', sortOrder: 1,
    destination: { type: 'PRODUCT', id: 'prd_test' } }) };
  const db = { collection: (name) => ({ where: () => ({ limit: () => ({
    get: async () => ({ docs: name === 'banners' ? [legacy] : [modern], size: 1 }),
  }) }) }), doc: (path) => ({ get: async () => ({ exists: true, data: () =>
    path.startsWith('mediaAssets/') ? { status: 'APPROVED', full: image,
      thumbnail: { storagePath: 'catalog/media/shared/thumb.webp' } }
      : { status: 'ACTIVE', availability: 'IN_STOCK' } }) }) };
  const result = await publicHome(db);
  assert.deepEqual(result.banners.map((item) => item.id), ['modern']);
});
