'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const destinations = require('./banner-destinations');

test('banner destination contract remains bounded and explicit', () => {
  assert.deepEqual(destinations.validate({ type: 'PRODUCT' }),
    { type: 'PRODUCT', limit: 20, cursor: undefined });
  assert.throws(() => destinations.validate({ type: 'PRODUCT', limit: 26 }));
  assert.throws(() => destinations.validate({ type: 'PRODUCT', private: true }));
  assert.throws(() => destinations.validate({ type: 'EXTERNAL' }));
  assert.equal(destinations.eligible('PRODUCT', { status: 'ACTIVE', availability: 'IN_STOCK' }), true);
  assert.equal(destinations.eligible('PRODUCT', { status: 'ACTIVE', availability: 'OUT_OF_STOCK' }), false);
  assert.equal(destinations.eligible('CATEGORY', { active: true }), true);
  assert.equal(destinations.eligible('BRAND', { active: false }), false);
});

test('marketing target selection includes active out-of-stock products without changing banner eligibility', async () => {
  const product = { id: 'prd_1', data: () => ({ name: 'Reviewed product', status: 'ACTIVE', availability: 'OUT_OF_STOCK', private: 'never return' }) };
  const query = { orderBy() { return this; }, limit() { return this; }, async get() { return { docs: [product], size: 1 }; } };
  const db = { collection(name) { assert.equal(name, 'products'); return query; } };
  const session = { uid: 'operator', grantVersion: 3 };
  assert.deepEqual(await destinations.list(db, session, { type: 'PRODUCT', limit: 20 }, 'CAMPAIGN'),
    { items: [{ id: 'prd_1', name: 'Reviewed product', availability: 'OUT_OF_STOCK' }] });
  assert.deepEqual(await destinations.list(db, session, { type: 'PRODUCT', limit: 20 }), { items: [] });
  assert.equal(destinations.eligible('PRODUCT', { status: 'DRAFT', availability: 'OUT_OF_STOCK' }, 'CAMPAIGN'), false);
  assert.throws(() => destinations.validate({ type: 'PRODUCT', purpose: 'private' }));
});
