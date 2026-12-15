'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const campaign = require('./campaign-validation');
const coupon = require('./coupon-validation');
const home = require('./home-section-validation');
const publicMarketing = require('./public-marketing');
const core = require('./marketing-core');
const base = { operationId: randomUUID(), expectedRevision: 0,
  label: 'Winter', kind: 'FLASH_SALE', priority: 50,
  target: { type: 'PRODUCT', ids: ['prd_1'] },
  discount: { type: 'PERCENT_BPS', valueMinorOrBps: 1500 },
  startAt: '2026-12-01T10:00:00.000Z', endAt: '2026-12-02T10:00:00.000Z' };
test('campaign validation enforces strict schedules, targets and discount bounds', () => {
  assert.equal(campaign.save(base).priority, 50);
  assert.throws(() => campaign.save({ ...base, endAt: base.startAt }));
  assert.throws(() => campaign.save({ ...base, target: { type: 'PRODUCT', ids: ['prd_1', 'prd_1'] } }));
  assert.throws(() => campaign.save({ ...base, discount: { type: 'PERCENT_BPS', valueMinorOrBps: 10001 } }));
  assert.throws(() => campaign.save({ ...base, unreviewed: true }));
});
test('coupon creation accepts no client code and validates limits', () => {
  const input = { ...base, globalLimit: 10, perUserLimit: 1 };
  delete input.kind; delete input.priority;
  assert.equal(coupon.create(input).globalLimit, 10);
  assert.throws(() => coupon.create({ ...input, code: 'ADMIN-CHOICE' }));
  assert.throws(() => coupon.create({ ...input, perUserLimit: 0 }));
  assert.equal(coupon.validate({ code: 'tn12345678', cart: [
    { productId: 'prd_1', variantId: 'var_1', quantity: 1 }] }).code, 'TN12345678');
});
test('Home sections enforce bounded products and typed campaigns', () => {
  const input = { operationId: randomUUID(), expectedRevision: 0, title: 'Flash',
    type: 'FLASH_SALES', campaignId: 'cmp_1', productIds: ['prd_1'], sortOrder: 1 };
  assert.deepEqual(home.save(input).productIds, ['prd_1']);
  assert.throws(() => home.save({ ...input, productIds: [] }));
  assert.throws(() => home.save({ ...input, productIds: Array(13).fill('prd_1') }));
  assert.throws(() => home.save({ ...input, type: 'FEATURED_PRODUCTS' }));
});
test('public coupon and promotion inputs fail closed before repository reads', async () => {
  await assert.rejects(publicMarketing.validateCoupon({ data: {} }, { db: null }),
    { code: 'unauthenticated' });
  await assert.rejects(publicMarketing.listPromotionProducts({ data: { limit: 13 } },
    { db: null }), { code: 'invalid-argument' });
  await assert.rejects(publicMarketing.getPublicCampaignQuote({ data: {
    productId: 'bad/path', variantId: 'var_1' } }, { db: null }),
  { code: 'invalid-argument' });
  await assert.rejects(publicMarketing.getCheckoutQuote({ data: { cart: [] } },
    { db: null }), { code: 'unauthenticated' });
});
test('server schedule uses inclusive start and exclusive expiry', () => {
  const window = { startAt: { toMillis: () => 1000 }, endAt: { toMillis: () => 2000 } };
  assert.equal(core.inSchedule(window, 999), false);
  assert.equal(core.inSchedule(window, 1000), true);
  assert.equal(core.inSchedule(window, 1999), true);
  assert.equal(core.inSchedule(window, 2000), false);
});
