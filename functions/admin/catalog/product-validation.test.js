'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('./product-validation');
const life = require('./catalog-lifecycle');
const { productIdFor, defaultVariantIdFor } = require('./product-repository');
const { variantIdFor } = require('./variant-repository');

test('product requests reject unknown authority, derived fields and unsupported filters', () => {
  const valid = { operationId: 'product-op-001', patch: { name: 'Blue Shirt' } };
  assert.equal(v.saveProduct(valid).patch.name, 'Blue Shirt');
  for (const request of [
    { ...valid, actorUid: 'forged' },
    { ...valid, patch: { name: 'Blue Shirt', status: 'ACTIVE' } },
    { ...valid, patch: { name: 'Blue Shirt', legacyId: 100 } },
    { ...valid, patch: { name: 'Blue Shirt', thumbnail: { url: 'https://x' } } },
    { ...valid, patch: { name: 'Blue Shirt', tags: Array(21).fill('tag') } },
    { ...valid, patch: { name: 'Blue Shirt', specifications: { Key: 4 } } },
  ]) assert.throws(() => v.saveProduct(request), { code: 'invalid-argument' });
  assert.throws(() => v.listProducts({ status: 'ACTIVE', categoryId: 'one', brandId: 'two' }),
    { code: 'invalid-argument' });
  assert.throws(() => v.listProducts({ searchPrefix: 'Blue', order: 'nameAsc' }),
    { code: 'invalid-argument' });
  assert.throws(() => v.listProducts({ limit: 26 }), { code: 'invalid-argument' });
});

test('variant prices, SKU and attributes are strict and normalized', () => {
  const valid = { productId: 'product_1', operationId: 'variant-op-001',
    patch: { sku: 'blue-m', name: 'Blue Medium', priceMinor: 100,
      mrpMinor: 120, sortOrder: 1, attributes: { color: 'Blue', size: 'M' } } };
  assert.equal(v.saveVariant(valid).patch.sku, 'BLUE-M');
  for (const patch of [
    { ...valid.patch, priceMinor: 0 },
    { ...valid.patch, priceMinor: 121 },
    { ...valid.patch, mrpMinor: 1.5 },
    { ...valid.patch, attributes: { color: '' } },
    { ...valid.patch, sku: 'space sku' },
    { ...valid.patch, available: 100 },
  ]) assert.throws(() => v.saveVariant({ ...valid, patch }), { code: 'invalid-argument' });
});

test('server identity allocation is deterministic and actor scoped', () => {
  assert.equal(productIdFor('admin', 'operation-001'), productIdFor('admin', 'operation-001'));
  assert.notEqual(productIdFor('admin', 'operation-001'), productIdFor('other', 'operation-001'));
  assert.notEqual(variantIdFor('admin', 'operation-001'), variantIdFor('other', 'operation-001'));
  assert.equal(defaultVariantIdFor('product_1'), defaultVariantIdFor('product_1'));
  assert.notEqual(defaultVariantIdFor('product_1'), defaultVariantIdFor('product_2'));
});

test('simple product request requires trusted SKU and prices', () => {
  const request = { operationId: 'simple-create-01', patch: { name: 'Simple Shirt',
    productType: 'SIMPLE', simpleVariant: { sku: 'shirt-01', priceMinor: 49900,
      mrpMinor: 69900 } } };
  assert.equal(v.saveProduct(request).patch.simpleVariant.sku, 'SHIRT-01');
  for (const patch of [
    { ...request.patch, simpleVariant: undefined },
    { ...request.patch, simpleVariant: { sku: 'bad sku', priceMinor: 49900, mrpMinor: 69900 } },
    { ...request.patch, simpleVariant: { sku: 'shirt-01', priceMinor: 70000, mrpMinor: 69900 } },
    { ...request.patch, productType: 'VARIABLE' },
  ]) assert.throws(() => v.saveProduct({ ...request, patch }), { code: 'invalid-argument' });
});

test('variant derivation preserves valid zero stock and rejects invalid inventory', () => {
  const item = { id: 'variant_1', productId: 'product_1', active: true,
    priceMinor: 100, mrpMinor: 125 };
  const stock = new Map([['variant_1', { productId: 'product_1', variantId: 'variant_1', available: 0 }]]);
  assert.deepEqual(life.derivedFromVariants([item], stock), {
    minPriceMinor: 100, maxPriceMinor: 100, minMrpMinor: 125,
    discountPercent: 20, availability: 'OUT_OF_STOCK',
  });
  assert.throws(() => life.derivedFromVariants([item], new Map()),
    { code: 'failed-precondition' });
});
