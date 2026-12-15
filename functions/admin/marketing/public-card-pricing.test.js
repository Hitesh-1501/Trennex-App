'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const card = require('./public-card-pricing');
const engine = require('./pricing');
const campaignRepository = require('./campaign-repository');

const now = Date.parse('2026-12-12T12:00:00Z');
const product = { status: 'ACTIVE', availability: 'IN_STOCK', minPriceMinor: 49900,
  categoryId: 'cat_1', brandId: 'br_1' };
const campaign = (discount, overrides = {}) => ({ id: 'cmp_1', priority: 1,
  target: { type: 'PRODUCT', ids: ['prd_1'] }, minEligibleMinor: 0,
  maxDiscountMinor: null, discount, endAt: new Date(now + 30000).toISOString(),
  ...overrides });

test('public card uses the checkout engine for fixed and percent discounts, without private data', () => {
  const percent = card.cardPrice('prd_1', product,
    [campaign({ type: 'PERCENT_BPS', valueMinorOrBps: 1000 }, { secret: 'private' })], now);
  assert.equal(percent.baseMinor, 49900);
  assert.equal(percent.effectiveMinor, 44910);
  assert.equal(percent.effectiveMinor, engine.quote([{ product: { id: 'prd_1',
    categoryId: 'cat_1', brandId: 'br_1' }, variantId: 'var_default', quantity: 1,
    unitPriceMinor: 49900, available: true, variantActive: true,
    productActive: true }], [campaign({ type: 'PERCENT_BPS', valueMinorOrBps: 1000 })])
    .totalMinor);
  assert.equal(percent.promotionDiscountMinor, 4990);
  assert.equal(percent.validUntil, new Date(now + 30000).toISOString());
  assert.equal(JSON.stringify(percent).includes('private'), false);
  const fixed = card.cardPrice('prd_1', product,
    [campaign({ type: 'FIXED_PER_ITEM', valueMinorOrBps: 500 })], now);
  assert.equal(fixed.effectiveMinor, 49400);
  assert.equal(card.cardPrice('prd_1', product, [], now).effectiveMinor, 49900);
});

test('unavailable products are omitted; Home IDs and reads are deduplicated and bounded', async () => {
  assert.equal(card.cardPrice('prd_1', { ...product, availability: 'OUT_OF_STOCK' }, [], now), null);
  assert.equal(card.cardPrice('prd_1', { ...product, status: 'ARCHIVED' }, [], now), null);
  let reads = 0;
  const db = { doc: (path) => ({ path }) };
  const prices = await card.forHome(db, [
    { productIds: ['prd_1', 'prd_1'] }, { productIds: ['prd_1'] }], [], now,
  async () => { reads++; return { exists: true, data: () => product }; });
  assert.equal(reads, 1);
  assert.equal(prices.length, 1);
  await assert.rejects(card.forHome(db,
    [{ productIds: Array.from({ length: 245 }, (_, i) => `prd_${i}`) }], [], now,
    async () => { throw new Error('Should not read'); }), /Too many/);
  assert.equal(card.requestedProductIds({ productIds: ['prd_1'] }).length, 1);
  assert.throws(() => card.requestedProductIds({ productIds: ['prd_1', 'prd_1'] }));
  assert.throws(() => card.requestedProductIds({ productIds: Array(101).fill('prd_1') }));
});

test('public eligibility includes campaign start and excludes exact expiry and inactive records', async () => {
  const timestamp = (value) => ({ toMillis: () => value,
    toDate: () => new Date(value) });
  const data = { status: 'PUBLISHED', active: true, kind: 'STANDARD', label: 'Sale',
    priority: 1, target: { type: 'PRODUCT', ids: ['prd_1'] },
    discount: { type: 'PERCENT_BPS', valueMinorOrBps: 1000 },
    minEligibleMinor: 0, maxDiscountMinor: null,
    startAt: timestamp(now), endAt: timestamp(now + 1000) };
  const db = { collection: () => ({ where: () => ({ limit: () => ({
    get: async () => ({ size: 2, docs: [
      { id: 'cmp_1', data: () => data },
      { id: 'cmp_inactive', data: () => ({ ...data, active: false }) },
    ] }),
  }) }) }), doc: (path) => ({ path }) };
  const read = async () => ({ exists: true, data: () => product });
  assert.equal((await campaignRepository.publicActive(db, now - 1, read)).length, 0);
  assert.deepEqual((await campaignRepository.publicActive(db, now, read))
    .map((item) => item.id), ['cmp_1']);
  assert.equal((await campaignRepository.publicActive(db, now + 1000, read)).length, 0);
  let unrelatedReads = 0;
  assert.equal((await campaignRepository.publicActive(db, now, async () => {
    unrelatedReads++;
    return { exists: true, data: () => product };
  }, { id: 'prd_other', categoryId: 'cat_other', brandId: 'br_other' })).length, 0);
  assert.equal(unrelatedReads, 0);
});
