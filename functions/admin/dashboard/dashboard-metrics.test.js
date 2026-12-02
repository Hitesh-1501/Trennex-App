const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseDashboardRequest } = require('./dashboard-validation');
const { utcWindow, inventorySummary, orderSummary } = require('./dashboard-metrics');

test('dashboard options are fixed and bounded', () => {
  assert.deepEqual(parseDashboardRequest({}), { days: 7, lowStockThreshold: 5 });
  assert.deepEqual(parseDashboardRequest({ days: 30, lowStockThreshold: 2 }),
    { days: 30, lowStockThreshold: 2 });
  for (const data of [null, [], { days: 31 }, { days: 0 }, { days: '7' },
    { lowStockThreshold: 0 }, { lowStockThreshold: 21 },
    { lowStockThreshold: 1.5 }, { uid: 'other' }, { days: 7, scopes: [] }]) {
    assert.equal(parseDashboardRequest(data), null);
  }
});

test('UTC activity window includes today and excludes next midnight', () => {
  const window = utcWindow(Date.parse('2026-12-02T23:59:59.999Z'), 7);
  assert.equal(window.start.toISOString(), '2026-11-26T00:00:00.000Z');
  assert.equal(window.end.toISOString(), '2026-12-03T00:00:00.000Z');
  assert.deepEqual([window.dates[0], window.dates.at(-1)], ['2026-11-26', '2026-12-02']);
  assert.equal(utcWindow(Date.parse('2027-01-01T00:00:00Z'), 30).dates.length, 30);
});

test('inventory buckets are exclusive and report unclassified records', () => {
  assert.deepEqual(inventorySummary({ total: 10, inStock: 4, lowStock: 3,
    outOfStock: 2 }, 5), {
    lowStockThreshold: 5, totalTrackedVariants: 10, inStockCount: 4,
    lowStockCount: 3, outOfStockCount: 2, unclassifiedCount: 1,
  });
  assert.throws(() => inventorySummary({ total: 1, inStock: 2,
    lowStock: 0, outOfStock: 0 }, 5));
});

test('orders distinguish placed COD value from collected payment value', () => {
  const window = utcWindow(Date.parse('2026-12-02T12:00:00Z'), 7);
  const data = orderSummary({ total: 2, valueCount: 2, valueMinor: 5025,
    daily: [0, 0, 0, 1, 0, 1, 0] }, window);
  assert.equal(data.totalApplicableOrders, 2);
  assert.deepEqual(data.countsByStatus, { CONFIRMED: 2 });
  assert.deepEqual(data.applicableOrderValue, { available: true, minor: 5025,
    currency: 'INR' });
  assert.deepEqual(data.collectedPaymentValue,
    { available: false, reason: 'NO_SETTLEMENT_LEDGER' });
  assert.deepEqual(orderSummary({ total: 0, valueCount: 0, valueMinor: 0,
    daily: Array(7).fill(0) }, window).applicableOrderValue,
  { available: true, minor: 0, currency: 'INR' });
  assert.deepEqual(orderSummary({ total: 2, valueCount: 1, valueMinor: 100,
    daily: Array(7).fill(0) }, window).applicableOrderValue,
  { available: false, reason: 'INCOMPLETE_ORDER_VALUE' });
  assert.deepEqual(orderSummary({ total: 1, valueCount: 1, valueMinor: 'bad',
    daily: Array(7).fill(0) }, window).applicableOrderValue,
  { available: false, reason: 'INVALID_ORDER_VALUE' });
});
