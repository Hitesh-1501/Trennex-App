'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const { request, hash, returnWindow, eligibility } = require('./order-resolution');
const { validateEventHistory } = require('./order-validation');

const doc = (id, value) => ({ id, exists: true, data: () => value,
  get: (key) => value[key] });
const at = Timestamp.fromDate(new Date('2026-12-20T12:00:00Z'));
test('strict actor-specific resolution requests bind reason and disposition', () => {
  const base = { orderId: 'order_1', expectedRevision: 0,
    operationId: 'operation_123' };
  const input = { ...base, action: 'CANCEL_ORDER', reasonCode: 'CHANGED_MIND' };
  assert.deepEqual(request(input, 'CUSTOMER'), input);
  assert.notEqual(hash('a', 'CUSTOMER', input),
    hash('a', 'CUSTOMER', { ...input, reasonCode: 'OTHER' }));
  assert.throws(() => request({ ...input, totalMinor: 1 }, 'CUSTOMER'));
  assert.throws(() => request({ ...input, reasonCode: 'private text' }, 'CUSTOMER'));
  assert.throws(() => request({ ...base, action: 'APPROVE_RETURN' }, 'CUSTOMER'));
  assert.throws(() => request({ ...base, action: 'CONFIRM_RETURN' }, 'ADMIN'));
  assert.deepEqual(request({ ...base, action: 'CONFIRM_RETURN',
    disposition: 'NON_RESTOCKABLE' }, 'ADMIN').disposition, 'NON_RESTOCKABLE');
});
test('cancellation ends at shipment and return requires delivered recognized snapshot policy', () => {
  const items = [doc('1', { returnPolicy: '7-day return' })];
  assert.equal(returnWindow(items), 7);
  assert.equal(returnWindow([doc('1', { returnPolicy: 'No returns' })]), 0);
  assert.equal(eligibility(doc('o', { status: 'PACKED' }), items,
    { action: 'CANCEL_ORDER' }, at), true);
  assert.equal(eligibility(doc('o', { status: 'SHIPPED' }), items,
    { action: 'CANCEL_ORDER' }, at), false);
  const deliveredAt = Timestamp.fromDate(new Date('2026-12-19T12:00:00Z'));
  assert.equal(eligibility(doc('o', { status: 'DELIVERED', deliveredAt }), items,
    { action: 'REQUEST_RETURN' }, at), true);
  assert.equal(eligibility(doc('o', { status: 'DELIVERED', deliveredAt }),
    [doc('1', { returnPolicy: 'No returns' })], { action: 'REQUEST_RETURN' }, at), false);
  assert.equal(eligibility(doc('o', { status: 'DELIVERED', deliveredAt,
    returnState: 'REJECTED' }), items, { action: 'REQUEST_RETURN' }, at), false);
});
test('bounded lifecycle replay validates cancellation and terminal rejected return', () => {
  const event = (sequence, type) => doc(`evt_${String(sequence).padStart(32, 'a')}`, {
    schemaVersion: 1, orderId: 'order_1', sequence, type,
    summaryCode: `ORDER_${type}`, occurredAt: at });
  const cancelled = [event(1, 'CANCELLED')];
  assert.equal(validateEventHistory({ status: 'CANCELLED', revision: 1,
    lastEventId: cancelled[0].id }, cancelled, 'order_1').length, 1);
  const delivered = ['PACKED', 'SHIPPED', 'IN_TRANSIT',
    'OUT_FOR_DELIVERY', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_REJECTED']
    .map((type, index) => event(index + 1, type));
  assert.equal(validateEventHistory({ status: 'DELIVERED', returnState: 'REJECTED',
    revision: 7, lastEventId: delivered.at(-1).id }, delivered, 'order_1').length, 7);
  assert.throws(() => validateEventHistory({ status: 'DELIVERED',
    returnState: 'APPROVED', revision: 7,
    lastEventId: delivered.at(-1).id }, delivered, 'order_1'));
  assert.throws(() => validateEventHistory({ status: 'DELIVERED',
    revision: 9, lastEventId: 'x' }, [...delivered, delivered[0], delivered[1]], 'order_1'));
});
