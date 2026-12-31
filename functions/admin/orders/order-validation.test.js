'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const v = require('./order-validation');
const policy = require('./order-lifecycle');

const now = Timestamp.fromDate(new Date('2026-12-17T12:00:00Z'));
const itemData = { productId: 'prd_a', variantId: 'var_a', sku: 'SKU-A',
  name: 'Saree', variantName: 'Maroon', quantity: 1, unitPriceMinor: 189900,
  unitMrpMinor: 349900, discountMinor: 160000, lineTotalMinor: 189900,
  imageUrl: 'https://example.test/image.png' };
const orderData = { schemaVersion: 1, orderNumber: 'TNX-TEST', userId: 'customer_a',
  status: 'CONFIRMED', currency: 'INR', subtotalMinor: 189900,
  discountMinor: 160000, shippingMinor: 0, taxMinor: 0, totalMinor: 189900,
  payment: { method: 'COD' }, itemCount: 1, placedAt: now, updatedAt: now,
  shippingAddress: { address: 'Example street', latitude: 11, longitude: 22 },
  recipient: { name: 'Example', phone: '0000000000' } };
const doc = (id, data) => ({ id, exists: true, data: () => data });
const current = (data = orderData, line = itemData) =>
  v.detailProjection(doc('order_a', data), [doc('1', line)]);

test('v1 and v2 original prices, quantity and missing revision project without fabrication', () => {
  const first = current();
  assert.equal(first.order.revision, 0);
  assert.equal(first.order.discountMinor, 160000);
  assert.equal(first.order.totalMinor, 189900);
  assert.deepEqual(first.allowedActions, ['MARK_PACKED', 'CANCEL_ORDER']);
  assert.equal(first.validForMutation, true);
  assert.deepEqual(first.order.shippingAddress,
    { address: 'Example street', flatNo: null, placeName: null, addressType: null });
  assert.equal(JSON.stringify(first).includes('latitude'), false);
  const second = current({ ...orderData, schemaVersion: 2, pricingVersion: 2,
    baseSellingSubtotalMinor: 189900, catalogMrpSavingsMinor: 160000,
    promotionDiscountMinor: 18990, couponDiscountMinor: 0,
    effectiveSubtotalMinor: 170910, totalMinor: 170910 },
  { ...itemData, pricingVersion: 2, baseSellingLineTotalMinor: 189900,
    catalogMrpSavingsMinor: 160000, promotionDiscountMinor: 18990,
    couponDiscountMinor: 0, lineTotalMinor: 170910 });
  assert.equal(second.order.totalMinor, 170910);
  assert.equal(second.order.promotionDiscountMinor, 18990);
  assert.equal(second.order.couponDiscountMinor, 0);
  assert.deepEqual(second.allowedActions, ['MARK_PACKED', 'CANCEL_ORDER']);
});

test('incomplete historical order is read-only and unsafe records reject', () => {
  const incomplete = current({ ...orderData, totalMinor: undefined });
  assert.equal(incomplete.order.totalMinor, null);
  assert.deepEqual(incomplete.allowedActions, []);
  assert.equal(incomplete.readOnlyReason, 'ORDER_NOT_ELIGIBLE');
  assert.equal(incomplete.validForMutation, false);
  const packed = current({ ...orderData, status: 'PACKED', revision: 1 });
  assert.deepEqual(packed.allowedActions, []);
  for (const change of [{ revision: -1 }, { schemaVersion: 3 },
    { status: 'UNKNOWN' }, { placedAt: 'fake' }, { currency: 'USD' }]) {
    assert.throws(() => current({ ...orderData, ...change }), { code: 'failed-precondition' });
  }
  assert.throws(() => current(orderData, { ...itemData, quantity: 0 }),
    { code: 'failed-precondition' });
  assert.deepEqual(current({ ...orderData, itemCount: 2 }).allowedActions, []);
  assert.deepEqual(current({ ...orderData, recipient: {} }).allowedActions, []);
  assert.deepEqual(current({ ...orderData, shippedAt: now }).allowedActions, []);
});

test('each fulfillment action requires its exact prior status and revision', () => {
  const order = { status: 'CONFIRMED', revision: 0 };
  assert.deepEqual(policy.transition(order, true, 'MARK_PACKED', 0),
    { allowed: true, beforeStatus: 'CONFIRMED', nextStatus: 'PACKED',
      summaryCode: 'ORDER_PACKED', nextRevision: 1 });
  assert.equal(policy.transition(order, true, 'MARK_SHIPPED', 0).allowed, false);
  assert.equal(policy.transition(order, true, 'MARK_PACKED', 1).reason, 'STALE_REVISION');
  for (let i = 1; i < policy.STEPS.length; i += 1) {
    const [before, action, after, code] = policy.STEPS[i];
    const progressed = { status: before, revision: i, lastEventId: 'evt_prev' };
    assert.deepEqual(policy.allowedActions(progressed, true),
      before === 'PACKED' ? [action, 'CANCEL_ORDER'] : [action]);
    assert.deepEqual(policy.transition(progressed, true, action, i),
      { allowed: true, beforeStatus: before, nextStatus: after,
        summaryCode: code, nextRevision: i + 1 });
    assert.equal(policy.transition(progressed, true, action, i - 1).reason, 'STALE_REVISION');
    assert.equal(policy.transition(progressed, true, 'MARK_PACKED', i).allowed, false);
  }
  assert.deepEqual(policy.allowedActions({ status: 'DELIVERED', revision: 5,
    lastEventId: 'evt_prev' }, true), []);
  assert.deepEqual(policy.allowedActions({ ...order, cancellationRequestId: 'c' }, true), []);
  assert.deepEqual(policy.allowedActions({ ...order, lastEventId: 'e' }, true), []);
});

test('strict bounded requests and customer-safe event allowlist', () => {
  assert.deepEqual(v.page({}, 'orders'), { status: null, returnState: null, placedFrom: null,
    placedBefore: null, limit: 25, cursor: null });
  for (const input of [{ limit: 26 }, { limit: 0 }, { limit: 2.5 },
    { status: 'UNKNOWN' }, { placedFrom: '2026-01-01T00:00:00Z' },
    { placedFrom: '2026-01-02T00:00:00Z', placedBefore: '2026-01-01T00:00:00Z' },
    { placedFrom: '2025-01-01T00:00:00Z', placedBefore: '2026-12-17T00:00:00Z' },
    { search: 'person' }]) assert.throws(() => v.page(input, 'orders'));
  assert.throws(() => v.detail({ orderId: 'a', extra: true }));
  const safe = { schemaVersion: 1, orderId: 'order_a', sequence: 1,
    type: 'PACKED', summaryCode: 'ORDER_PACKED', occurredAt: now };
  assert.equal(v.event(doc('evt_a', safe), 'order_a').sequence, 1);
  assert.throws(() => v.event(doc('evt_a', { ...safe, actorUid: 'private' }), 'order_a'),
    { code: 'failed-precondition' });
});
