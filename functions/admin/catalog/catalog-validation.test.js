'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const validation = require('./catalog-validation');
const { keyPath } = require('./catalog-keys');
const { encodeCursor, decodeCursor } = require('./catalog-cursor');
const { argumentsFor } = require('./migrate-catalog');

test('strict save validation rejects authority, unknown fields and invalid types', () => {
  const valid = { operationId: 'operation-123', patch: { name: 'Home Goods', sortOrder: 1 } };
  assert.equal(validation.save(valid, 'category').patch.name, 'Home Goods');
  for (const data of [
    { ...valid, uid: 'admin' },
    { ...valid, patch: { ...valid.patch, active: true } },
    { ...valid, patch: { ...valid.patch, name: ' Home Goods' } },
    { ...valid, patch: { ...valid.patch, parentId: 'categories/other' } },
    { ...valid, operationId: 'short' },
    { ...valid, patch: { name: 'Home Goods', sortOrder: 1.5 } },
  ]) assert.throws(() => validation.save(data, 'category'), { code: 'invalid-argument' });
  assert.throws(() => validation.save({ ...valid, categoryId: 'home' }, 'category'),
    { code: 'invalid-argument' });
});

test('names, slugs and reserved keys are deterministic and bounded', () => {
  assert.equal(validation.normalizedName('Home  Goods'), 'home goods');
  assert.equal(validation.slugFromName('Café Home'), 'cafe-home');
  assert.equal(keyPath('brandName', 'home'), keyPath('brandName', 'home'));
  assert.notEqual(keyPath('brandName', 'home'), keyPath('categoryName', 'home'));
  assert.throws(() => validation.slug('Bad Slug'), { code: 'invalid-argument' });
  assert.throws(() => validation.name('x'.repeat(121)), { code: 'invalid-argument' });
});

test('cursor binds entity and filters and rejects malformed positions', () => {
  const options = { limit: 2, parentId: null, active: true };
  const session = { uid: 'admin-1', grantVersion: 2 };
  const cursor = encodeCursor('category', options, session, { sortOrder: 3, id: 'abc' });
  assert.equal(decodeCursor('category', { ...options, cursor }, session).id, 'abc');
  assert.throws(() => decodeCursor('category', { ...options, active: false, cursor }, session),
    { code: 'invalid-argument' });
  assert.throws(() => decodeCursor('brand', { ...options, cursor }, session),
    { code: 'invalid-argument' });
  assert.throws(() => decodeCursor('category', { ...options, cursor },
    { uid: 'other', grantVersion: 2 }), { code: 'invalid-argument' });
  assert.throws(() => decodeCursor('category', { ...options, cursor: '@@@' }, session),
    { code: 'invalid-argument' });
  assert.throws(() => validation.page({ limit: 51 }, 'category'),
    { code: 'invalid-argument' });
});

test('migration CLI refuses ambiguous targets and staging without explicit approval', () => {
  const demo = { GCLOUD_PROJECT: 'demo-trennex', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' };
  assert.equal(argumentsFor(['--mode=dry-run', '--project=demo-trennex',
    '--confirm=demo-trennex'], demo).mode, 'dry-run');
  assert.throws(() => argumentsFor(['--mode=backfill', '--project=demo-trennex',
    '--confirm=trennex-staging-ebbeb'], demo));
  const staging = { GCLOUD_PROJECT: 'trennex-staging-ebbeb', GOOGLE_APPLICATION_CREDENTIALS: 'private.json' };
  assert.throws(() => argumentsFor(['--mode=inspect', '--project=trennex-staging-ebbeb',
    '--confirm=trennex-staging-ebbeb'], staging));
  assert.throws(() => argumentsFor(['--mode=inspect', '--project=trennex-ebbeb',
    '--confirm=trennex-ebbeb'], { GCLOUD_PROJECT: 'trennex-ebbeb' }));
});
