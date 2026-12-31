'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const { contribution, checkContribution, applyTotals, zero, laneFor,
  dayFor, receiptId, cancellationId, cancellation,
  checkMetricContribution } = require('./metric-policy');

test('UTC placement bucket is stable across midnight and digest is deterministic', () => {
  const before = Timestamp.fromDate(new Date('2026-12-17T23:59:59.999Z'));
  const after = Timestamp.fromDate(new Date('2026-12-18T00:00:00.001Z'));
  assert.equal(dayFor(before), '2026-12-17');
  assert.equal(dayFor(after), '2026-12-18');
  const orderId = 'order_midnight';
  const fields = { orderId, placedAt: before, totalMinor: 1250,
    currency: 'INR', sourceSchemaVersion: 2, lane: laneFor(orderId), sequence: 1 };
  const item = contribution(fields);
  assert.deepEqual(contribution(fields), item);
  assert.deepEqual(checkContribution(item, orderId), item);
  assert.throws(() => checkContribution({ ...item, totalMinor: 1251 }, orderId),
    /CONTRIBUTION_DIGEST_MISMATCH/);
});
test('versioned cancellation delta preserves placement counts and original UTC bucket', () => {
  const orderId = 'cancel_policy_1';
  const placedAt = Timestamp.fromDate(new Date('2026-12-17T23:59:59Z'));
  const cancelledAt = Timestamp.fromDate(new Date('2026-12-18T00:00:01Z'));
  const placement = contribution({ orderId, placedAt, totalMinor: 170910,
    currency: 'INR', sourceSchemaVersion: 2, lane: laneFor(orderId), sequence: 1 });
  const delta = cancellation({ orderId, placedAt, cancelledAt,
    placementDigest: placement.digest, totalMinor: placement.totalMinor,
    currency: 'INR', lane: placement.lane, sequence: 2 });
  assert.equal(delta.day, '2026-12-17');
  assert.equal(delta.schemaVersion, 2);
  assert.equal(delta.type, 'CANCELLATION');
  assert.deepEqual(checkMetricContribution(delta, cancellationId(orderId)), delta);
  assert.deepEqual(applyTotals(applyTotals(zero(), placement), delta), {
    placedCount: 1, placedValueMinor: 170910,
    cancelledCount: 1, cancelledValueMinor: 170910,
  });
  assert.throws(() => checkMetricContribution({ ...delta, totalMinor: 1 },
    cancellationId(orderId)), /CANCELLATION_DIGEST_MISMATCH/);
  assert.throws(() => applyTotals(zero(), delta), /INVALID_METRIC_TOTALS/);
});

test('cancelled history preserves original placement value exactly once in totals', () => {
  const orderId = 'cancelled_history';
  const item = contribution({ orderId, placedAt: Timestamp.fromDate(
    new Date('2026-12-17T12:00:00Z')), totalMinor: 170910,
  currency: 'INR', sourceSchemaVersion: 1, cancelled: true,
  lane: laneFor(orderId), sequence: 1 });
  assert.deepEqual(applyTotals(zero(), item), {
    placedCount: 1, placedValueMinor: 170910,
    cancelledCount: 1, cancelledValueMinor: 170910,
  });
  assert.equal(receiptId('g2', item.lane, 1),
    `g2_${String(item.lane).padStart(2, '0')}_0000000000000001`);
  assert.throws(() => applyTotals({ ...zero(), placedValueMinor: Number.MAX_SAFE_INTEGER }, item),
    /INVALID_METRIC_INTEGER/);
});
