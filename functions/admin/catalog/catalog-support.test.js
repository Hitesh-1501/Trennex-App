'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { referenceRequest } = require('./catalog-support');

test('bounded reference lookup accepts explicit identifiers only', () => {
  assert.deepEqual(referenceRequest({ categoryIds: ['cat'], brandIds: ['brand'] }),
    { categories: ['cat'], brands: ['brand'] });
  for (const request of [
    {}, { categoryIds: ['cat', 'cat'] }, { categoryIds: ['cat/other'] },
    { brandIds: Array(51).fill('brand') }, { categoryIds: ['cat'], uid: 'admin' },
  ]) assert.throws(() => referenceRequest(request), { code: 'invalid-argument' });
});
