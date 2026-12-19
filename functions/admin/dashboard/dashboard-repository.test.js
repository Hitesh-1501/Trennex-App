const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const repository = require('./dashboard-repository');
const { buildDashboard } = require('./dashboard-service');
const { utcWindow, orderSummary } = require('./dashboard-metrics');

function fakeDb(data) {
  const reads = [];
  function query(name, filters = [], order = null, cap = null) {
    const rows = () => {
      let result = data[name] || [];
      for (const [field, op, value] of filters) {
        const right = value?.toDate?.() || value;
        result = result.filter((item) => {
          const leftValue = field.split('.').reduce((value, part) => value?.[part], item.data);
          const left = leftValue?.toDate?.() || leftValue;
          if (left === undefined) return false;
          const a = left instanceof Date ? left.getTime() : left;
          const b = right instanceof Date ? right.getTime() : right;
          return op === 'in' ? b.includes(a) : op === '==' ? a === b : op === '>=' ? a >= b
            : op === '<=' ? a <= b : op === '>' ? a > b : a < b;
        });
      }
      if (order) result = [...result].sort((a, b) => {
        const first = a.data[order[0]]?.toDate?.() || a.data[order[0]];
        const second = b.data[order[0]]?.toDate?.() || b.data[order[0]];
        return (first > second ? 1 : first < second ? -1 : 0)
          * (order[1] === 'desc' ? -1 : 1);
      });
      return result;
    };
    return {
      where: (field, op, value) => query(name, [...filters, [field, op, value]], order, cap),
      orderBy: (field, direction) => query(name, filters, [field, direction], cap),
      limit: (size) => query(name, filters, order, size),
      count: () => ({ get: async () => {
        reads.push({ name, kind: 'count', filters });
        return { data: () => ({ count: rows().length }) };
      } }),
      aggregate: () => ({ get: async () => {
        reads.push({ name, kind: 'sum', filters });
        return { data: () => ({ totalMinor: rows().reduce((sum, item) =>
          sum + (typeof item.data.totalMinor === 'number' ? item.data.totalMinor : 0), 0) }) };
      } }),
      get: async () => {
        assert.ok(cap > 0 && cap <= 10, 'document query must be bounded');
        reads.push({ name, kind: 'list', cap, filters, order });
        return { docs: rows().slice(0, cap).map((item) => ({
          id: item.id, data: () => item.data,
        })) };
      },
    };
  }
  return { collection: (name) => query(name),
    collectionGroup: (name) => query(`group:${name}`), reads };
}

test('catalog, inventory and banner queries use server counts and bounded alerts', async () => {
  const db = fakeDb({
    products: [{ id: 'p1', data: { status: 'ACTIVE' } },
      { id: 'p2', data: { status: 'DRAFT' } }],
    categories: [{ id: 'c1', data: { active: true } }],
    brands: [{ id: 'b1', data: { active: true } }],
    'group:variants': [{ id: 'v1', data: {} }, { id: 'v2', data: {} }],
    inventory: [{ id: 'v1', data: { productId: 'p1', available: 0 } },
      { id: 'v2', data: { productId: 'p1', available: 3 } },
      { id: 'v3', data: { productId: 'p1', available: 9 } },
      { id: 'v4', data: { productId: 'p1' } }],
    banners: [{ id: 'a', data: { active: true } },
      { id: 'b', data: { active: false } }],
  });
  assert.deepEqual(await repository.loadCatalog(db), {
    activeProducts: 1, categories: 1, brands: 1, variants: 2,
  });
  const result = await buildDashboard(db, ['inventory', 'promotions'],
    { days: 7, lowStockThreshold: 5 }, Date.parse('2026-12-02T12:00:00Z'));
  assert.deepEqual(result.sections.inventory, {
    lowStockThreshold: 5, totalTrackedVariants: 4,
    inStockCount: 1, lowStockCount: 1, outOfStockCount: 1,
    unclassifiedCount: 1, alerts: [
      { variantId: 'v1', productId: 'p1', available: 0 },
      { variantId: 'v2', productId: 'p1', available: 3 },
    ],
  });
  assert.deepEqual(result.sections.promotions, { activeBanners: 1, inactiveBanners: 1 });
  assert.equal(db.reads.filter((read) => read.kind === 'list').length, 1);
  assert.equal(db.reads.filter((read) => read.kind === 'list')[0].cap, 10);
});

test('legacy query-matched projection remains explicitly unverified', async () => {
  const at = (date) => Timestamp.fromDate(new Date(date));
  const db = fakeDb({ orders: [
    { id: 'o1', data: { schemaVersion: 1, status: 'CONFIRMED', currency: 'INR', payment: { method: 'COD' },
      totalMinor: 2500, placedAt: at('2026-12-02T11:00:00Z'),
      shippingAddress: { phone: 'private' }, userId: 'private-user' } },
    { id: 'o2', data: { schemaVersion: 2, status: 'PACKED', currency: 'INR', payment: { method: 'COD' },
      totalMinor: 1000, placedAt: at('2026-11-26T00:00:00Z') } },
    { id: 'old', data: { schemaVersion: 1, status: 'CANCELLED', currency: 'INR', payment: { method: 'COD' },
      totalMinor: 500, placedAt: at('2026-11-25T23:59:59Z') } },
    { id: 'legacy', data: { status: 'PENDING', totalMinor: 900,
      placedAt: at('2026-12-02T10:00:00Z') } },
    { id: 'wrong', data: { schemaVersion: 1, status: 'CONFIRMED', currency: 'USD',
      totalMinor: 300, placedAt: at('2026-12-02T10:00:00Z') } },
  ] });
  const window = utcWindow(Date.parse('2026-12-02T12:00:00Z'), 7);
  const raw = await repository.loadOrders(db, window);
  const result = { sections: { orders: { ...orderSummary(raw, window), recent: raw.recent } } };
  assert.equal(raw.total, 3);
  assert.equal(result.sections.orders.totalPlacedOrders, 3);
  assert.equal(result.sections.orders.cancelledOrders, 1);
  assert.equal(result.sections.orders.placedOrderValue.available, false);
  assert.equal(result.sections.orders.activity.reduce((sum, day) => sum + day.count, 0), 2);
  assert.equal(result.sections.orders.activity[0].count, 1);
  assert.equal(result.sections.orders.activity[6].count, 1);
  assert.equal(result.sections.orders.recent.length, 3);
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.equal(result.sections.orders.collectedPaymentValue.available, false);
  assert.ok(db.reads.every((read) => read.kind !== 'list' || read.cap <= 10));
});

test('missing or malformed order values are unavailable rather than revenue', async () => {
  const db = fakeDb({ orders: [{ id: 'broken', data: {
    schemaVersion: 1, status: 'CONFIRMED', currency: 'INR', payment: { method: 'COD' },
    placedAt: Timestamp.fromDate(new Date('2026-12-02T08:00:00Z')),
  } }] });
  const window = utcWindow(Date.parse('2026-12-02T12:00:00Z'), 7);
  const raw = await repository.loadOrders(db, window);
  const result = { sections: { orders: { ...orderSummary(raw, window), recent: raw.recent } } };
  assert.deepEqual(result.sections.orders.placedOrderValue,
    { available: false, reason: 'UNVERIFIED_ORDER_INTEGRITY' });
  assert.equal(result.sections.orders.recent[0].totalMinor, null);
});

test('empty database returns zero counts and no fabricated payments', async () => {
  const db = fakeDb({});
  const result = await buildDashboard(db,
    ['catalog', 'inventory', 'promotions'],
    { days: 7, lowStockThreshold: 5 }, Date.parse('2026-12-02T12:00:00Z'));
  const window = utcWindow(Date.parse('2026-12-02T12:00:00Z'), 7);
  const orders = orderSummary(await repository.loadOrders(db, window), window);
  assert.equal(result.sections.catalog.activeProducts, 0);
  assert.equal(result.sections.inventory.totalTrackedVariants, 0);
  assert.equal(orders.totalPlacedOrders, 0);
  assert.deepEqual(orders.placedOrderValue,
    { available: true, minor: 0, currency: 'INR' });
  assert.deepEqual(orders.collectedPaymentValue,
    { available: false, reason: 'NO_SETTLEMENT_LEDGER' });
  assert.equal(result.sections.promotions.activeBanners, 0);
});
