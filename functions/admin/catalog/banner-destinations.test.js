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
