'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { entitySummary, entityDetail } = require('./catalog-repository');

const base = { slug: 'tops', name: 'Tops', active: true, sortOrder: 2, revision: 3 };
const icon = { storagePath: 'catalog/categories/tops.png', url: 'https://example.test/tops.png',
  altText: 'Tops', privateToken: 'never-return' };

test('category list returns only approved public icon and description metadata', () => {
  const item = entitySummary('category', 'tops', { ...base, description: 'Existing copy',
    parentId: null, level: 0, icon, privateNote: 'never-return' });
  assert.deepEqual(item, { id: 'tops', ...base, description: 'Existing copy',
    parentId: null, level: 0, icon: { storagePath: icon.storagePath,
      url: icon.url, altText: 'Tops' } });
  assert.equal(JSON.stringify(item).includes('never-return'), false);
  assert.deepEqual(entityDetail('category', 'tops', { ...base, parentId: null,
    level: 0, path: ['tops'], icon }).path, ['tops']);
});

test('missing metadata is an empty description and null icon', () => {
  assert.deepEqual(entitySummary('category', 'tops', { ...base, parentId: null,
    level: 0 }), { id: 'tops', ...base, description: '', parentId: null,
    level: 0, icon: null });
  assert.deepEqual(entitySummary('brand', 'atlas', base),
    { id: 'atlas', ...base, description: '', logo: null });
});

test('unapproved media is withheld and malformed descriptions fail closed', () => {
  const unsafe = { ...base, parentId: null, level: 0, icon: {
    storagePath: 'private/secret.png', url: 'https://example.test/secret.png' } };
  assert.equal(entitySummary('category', 'tops', unsafe).icon, null);
  assert.equal(entitySummary('category', 'tops', { ...unsafe,
    icon: { storagePath: 'catalog/categories/../secret.png', url: 'https://example.test/a' } }).icon, null);
  assert.throws(() => entitySummary('brand', 'atlas', { ...base, description: { secret: true } }),
    { code: 'failed-precondition' });
});
