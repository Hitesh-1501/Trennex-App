'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hasActiveDestination, hasActiveMedia } = require('./banner-references');

function fixture(docs) {
  let field;
  let value;
  const db = { collection: (name) => {
    assert.equal(name, 'marketingBanners');
    return { where: (key, op, target) => {
      assert.equal(op, '=='); field = key; value = target;
      return { limit: (limit) => {
        assert.equal(limit, 101);
        return { field, value };
      } };
    } };
  } };
  const tx = { get: async () => ({ size: docs.length,
    docs: docs.map((data) => ({ data: () => data })) }) };
  return { tx, db };
}

test('archive reference lookup accepts only matching active published v2 banners', async () => {
  const docs = [
    { schemaVersion: 2, status: 'DRAFT', active: false, destination: { type: 'PRODUCT' } },
    { schemaVersion: 2, status: 'PUBLISHED', active: false, destination: { type: 'PRODUCT' } },
    { schemaVersion: 2, status: 'PUBLISHED', active: true, destination: { type: 'CATEGORY' } },
  ];
  const { tx, db } = fixture(docs);
  assert.equal(await hasActiveDestination(tx, db, 'PRODUCT', 'prd_1'), false);
  docs.push({ schemaVersion: 2, status: 'PUBLISHED', active: true,
    destination: { type: 'PRODUCT' } });
  assert.equal(await hasActiveDestination(tx, db, 'PRODUCT', 'prd_1'), true);
  assert.equal(await hasActiveMedia(tx, db, 'med_1'), true);
});

test('saturated archive reference query fails closed', async () => {
  const { tx, db } = fixture(Array.from({ length: 101 }, () => ({ status: 'DRAFT' })));
  assert.equal(await hasActiveMedia(tx, db, 'med_1'), true);
});
