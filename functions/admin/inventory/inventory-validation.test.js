'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('./inventory-validation');
const { quantities, adjust, stockState, availability } = require('./inventory-model');
const { sold, movementId } = require('./inventory-checkout');

const stock = { productId: 'prd_test', variantId: 'var_test', onHand: 10,
  reserved: 2, available: 8, lowStockThreshold: 5, revision: 2 };
const input = { variantId: 'var_test', expectedRevision: 2, operationId: 'operation-123',
  mode: 'DELTA', deltaOnHand: 3, reasonCode: 'RECEIPT' };

test('adjustment validates exact fields, safe integers and reason codes', () => {
  assert.equal(v.adjustInput(input).note, '');
  for (const change of [{ deltaOnHand: 0 }, { deltaOnHand: 1.5 },
    { deltaOnHand: Number.MAX_SAFE_INTEGER + 1 }, { reasonCode: 'FAKE' },
    { expectedRevision: -1 }, { targetOnHand: 4 }, { note: 'bad\ntext' }]) {
    assert.throws(() => v.adjustInput({ ...input, ...change }), v.InventoryError);
  }
  assert.throws(() => v.adjustInput({ ...input, reserved: 4 }), v.InventoryError);
  assert.deepEqual(v.adjustInput({ ...input, mode: 'SET', deltaOnHand: undefined,
    targetOnHand: 7, reasonCode: 'COUNT_CORRECTION' }).targetOnHand, 7);
  assert.throws(() => v.listInput({ limit: 1000 }), v.InventoryError);
  assert.equal(v.listInput({ stockState: 'LOW_STOCK', active: false }).limit, 25);
});

test('quantity invariants and revision-zero compatibility fail closed', () => {
  assert.equal(quantities(stock, 'var_test').revision, 2);
  assert.equal(quantities({ ...stock, revision: undefined }, 'var_test').revision, 0);
  for (const change of [{ onHand: -1 }, { reserved: 11 }, { available: 3 },
    { onHand: Number.MAX_SAFE_INTEGER + 1 }, { revision: -1 }]) {
    assert.throws(() => quantities({ ...stock, ...change }, 'var_test'), v.InventoryError);
  }
});

test('DELTA and SET preserve reservations and reject overflow or stale revision', () => {
  const add = adjust(stock, input);
  assert.deepEqual({ onHand: add.onHand, reserved: add.reserved,
    available: add.available, revision: add.revision, kind: add.kind },
  { onHand: 13, reserved: 2, available: 11, revision: 3, kind: 'RECEIPT' });
  assert.equal(adjust(stock, { ...input, deltaOnHand: -3,
    reasonCode: 'DAMAGE' }).kind, 'REMOVAL');
  assert.equal(adjust(stock, { ...input, mode: 'SET', targetOnHand: 2 }).kind,
    'CORRECTION');
  assert.throws(() => adjust(stock, { ...input, expectedRevision: 1 }), v.InventoryError);
  assert.throws(() => adjust(stock, { ...input, deltaOnHand: -9 }), v.InventoryError);
  assert.throws(() => adjust(stock, { ...input, deltaOnHand: Number.MAX_SAFE_INTEGER }),
    v.InventoryError);
});

test('checkout leaves reserved unchanged and uses deterministic movement IDs', () => {
  const result = sold(stock, 'var_test', 'prd_test', 3);
  assert.deepEqual(result.after, { onHand: 7, available: 5, revision: 3 });
  assert.equal(movementId('uid', 'request', 'var_test'),
    movementId('uid', 'request', 'var_test'));
  assert.notEqual(movementId('uid', 'request', 'var_test'),
    movementId('uid', 'request', 'var_other'));
  assert.throws(() => sold(stock, 'var_test', 'prd_test', 9), v.InventoryError);
  assert.equal(sold({ ...stock, revision: undefined }, 'var_test',
    'prd_test', 1).after.revision, 1);
});

test('stock states use variant threshold; product projection uses aggregate active stock', () => {
  assert.equal(stockState({ ...stock, available: 0 }), 'OUT_OF_STOCK');
  assert.equal(stockState({ ...stock, available: 5 }), 'LOW_STOCK');
  assert.equal(stockState(stock), 'IN_STOCK');
  const variants = [{ id: 'var_test', active: true },
    { id: 'var_other', active: false }];
  const inventory = new Map([['var_test', stock], ['var_other',
    { ...stock, variantId: 'var_other', available: 100, onHand: 102 }]]);
  assert.equal(availability(variants, inventory), 'LOW_STOCK');
  inventory.set('var_test', { ...stock, available: 0, onHand: 2 });
  assert.equal(availability(variants, inventory), 'OUT_OF_STOCK');
  inventory.set('var_test', { ...stock, available: 11, onHand: 13 });
  assert.equal(availability(variants, inventory), 'IN_STOCK');
});
