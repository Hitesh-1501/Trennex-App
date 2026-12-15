'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('./pricing');
const line = (variantId = 'var_1', quantity = 1) => ({
  product: { id: 'prd_1', categoryId: 'cat_1', brandId: 'br_1' }, variantId,
  unitPriceMinor: 49900, quantity, available: true, productActive: true,
  variantActive: true,
});
const campaign = (id, priority, discount) => ({ id, priority,
  target: { type: 'PRODUCT', ids: ['prd_1'] }, minEligibleMinor: 0,
  maxDiscountMinor: null, discount });
test('basis-point rounding and fixed discounts use integer minor units', () => {
  assert.equal(p.saving(101, { type: 'PERCENT_BPS', valueMinorOrBps: 2500 }), 25);
  assert.equal(p.saving(101, { type: 'FIXED_PER_ITEM', valueMinorOrBps: 150 }), 101);
  assert.equal(p.saving(101, { type: 'FIXED_PER_ITEM', valueMinorOrBps: 150 }, 15), 15);
  assert.equal(p.saving(1000000000000, { type: 'PERCENT_BPS', valueMinorOrBps: 9999 }), 999900000000);
});
test('campaign priority, saving, then ID selects exactly one per line', () => {
  const choices = [campaign('cmp_z', 2, { type: 'PERCENT_BPS', valueMinorOrBps: 5000 }),
    campaign('cmp_a', 2, { type: 'FIXED_PER_ITEM', valueMinorOrBps: 24950 }),
    campaign('cmp_high', 3, { type: 'PERCENT_BPS', valueMinorOrBps: 1000 })];
  assert.equal(p.campaignForLine(line(), choices).campaign.id, 'cmp_high');
  assert.equal(p.campaignForLine(line(), choices.slice(0, 2)).campaign.id, 'cmp_a');
  assert.equal(p.campaignForLine({ ...line(), available: false }, choices), null);
  assert.equal(p.campaignForLine(line('var_1', 2), [campaign('cmp_fixed', 1,
    { type: 'FIXED_PER_ITEM', valueMinorOrBps: 500 })]).amount, 1000);
});
test('coupon overrides campaigns without stacking; simple and variable IDs retain base prices', () => {
  const lines = [line('var_default'), line('var_manual', 2)];
  const automatic = p.quote(lines, [campaign('cmp_one', 1,
    { type: 'PERCENT_BPS', valueMinorOrBps: 1000 })]);
  assert.equal(automatic.promotionDiscountMinor, 14970);
  const coupon = p.quote(lines, [], { id: 'cpn_one',
    target: { type: 'CATEGORY', ids: ['cat_1'] }, minEligibleMinor: 10000,
    maxDiscountMinor: 10001, discount: { type: 'FIXED_PER_ITEM', valueMinorOrBps: 20000 } });
  assert.equal(coupon.promotionDiscountMinor, 0);
  assert.equal(coupon.couponDiscountMinor, 10001);
  assert.equal(coupon.totalMinor, coupon.baseSubtotalMinor - 10001);
  assert.equal(coupon.lines.reduce((sum, item) => sum + item.couponDiscountMinor, 0), 10001);
  assert.equal(coupon.lines[0].baseMinor, 49900);
  assert.equal(p.quote([{ ...line(), unitMrpMinor: 69900 }], []).catalogMrpSavingsMinor, 20000);
});
test('invalid money, ineligible coupon, duplicates and overflow fail closed', () => {
  assert.throws(() => p.quote([line(), line()], []), /Duplicate/);
  assert.throws(() => p.quote([{ ...line(), unitPriceMinor: Number.MAX_SAFE_INTEGER }], []));
  assert.throws(() => p.quote([line()], [], { id: 'cpn',
    target: { type: 'BRAND', ids: ['other'] }, minEligibleMinor: 0,
    maxDiscountMinor: null, discount: { type: 'PERCENT_BPS', valueMinorOrBps: 1000 } }));
});
