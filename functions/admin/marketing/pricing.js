'use strict';

// Pure, integer-minor-unit policy. Checkout owns product, variant, stock and order writes.
const MAX = 1000000000000;
function money(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX) throw new RangeError('Invalid money');
  return value;
}
function add(a, b) { return money(money(a) + money(b)); }
function saving(baseMinor, discount, cap = null) {
  const base = money(baseMinor);
  const value = money(discount.valueMinorOrBps);
  const raw = discount.type === 'PERCENT_BPS'
    ? Number((BigInt(base) * BigInt(value)) / 10000n) : value;
  if (!Number.isSafeInteger(raw) || (discount.type === 'PERCENT_BPS' && value > 10000)) {
    throw new RangeError('Invalid discount');
  }
  return Math.min(base, raw, cap === null ? base : money(cap));
}
function targetMatches(target, product) {
  if (!target || !Array.isArray(target.ids)) return false;
  const key = { PRODUCT: product.id, CATEGORY: product.categoryId, BRAND: product.brandId }[target.type];
  return typeof key === 'string' && target.ids.includes(key);
}
function campaignForLine(line, campaigns) {
  const base = money(line.unitPriceMinor) * money(line.quantity);
  money(base);
  if (!line.available || !line.variantActive || !line.productActive) return null;
  const eligible = campaigns.filter((campaign) => targetMatches(campaign.target, line.product)
    && base >= campaign.minEligibleMinor)
    .map((campaign) => {
      const discount = campaign.discount.type === 'FIXED_PER_ITEM'
        ? { ...campaign.discount, valueMinorOrBps: money(
          campaign.discount.valueMinorOrBps * line.quantity) }
        : campaign.discount;
      return { campaign, amount: saving(base, discount, campaign.maxDiscountMinor) };
    });
  eligible.sort((a, b) => b.campaign.priority - a.campaign.priority
    || b.amount - a.amount || a.campaign.id.localeCompare(b.campaign.id));
  return eligible[0] ?? null;
}
function allocate(total, lines) {
  money(total);
  const eligible = lines.filter((line) => line.eligible);
  const subtotal = eligible.reduce((sum, line) => add(sum, line.baseMinor), 0);
  if (!subtotal || total > subtotal) throw new RangeError('Invalid allocation');
  const result = new Map();
  let used = 0;
  for (const line of eligible) {
    const amount = Number((BigInt(total) * BigInt(line.baseMinor)) / BigInt(subtotal));
    result.set(line.key, amount);
    used = add(used, amount);
  }
  const sorted = [...eligible].sort((a, b) => a.key.localeCompare(b.key));
  for (let i = 0; i < total - used; i++) {
    const line = sorted[i % sorted.length];
    result.set(line.key, result.get(line.key) + 1);
  }
  return result;
}
function quote(lines, campaigns, coupon = null) {
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 50
      || !Array.isArray(campaigns) || campaigns.length > 20) throw new RangeError('Invalid quote');
  const baseLines = lines.map((line) => {
    const baseMinor = money(line.unitPriceMinor * line.quantity);
    if (!line.product || !line.product.id || !line.variantId) throw new RangeError('Invalid line');
    const mrpMinor = line.unitMrpMinor === undefined ? line.unitPriceMinor : money(line.unitMrpMinor);
    const catalogMrpSavingsMinor = money(Math.max(0, mrpMinor - line.unitPriceMinor) * line.quantity);
    return { ...line, baseMinor, catalogMrpSavingsMinor,
      key: `${line.product.id}:${line.variantId}` };
  });
  if (new Set(baseLines.map((line) => line.key)).size !== baseLines.length) throw new RangeError('Duplicate line');
  const baseSubtotalMinor = baseLines.reduce((sum, line) => add(sum, line.baseMinor), 0);
  const catalogMrpSavingsMinor = baseLines.reduce((sum, line) =>
    add(sum, line.catalogMrpSavingsMinor), 0);
  let discounts;
  if (coupon) {
    const eligible = baseLines.map((line) => ({ ...line,
      eligible: line.available && line.variantActive && line.productActive
        && targetMatches(coupon.target, line.product) }));
    const eligibleSubtotal = eligible.filter((line) => line.eligible)
      .reduce((sum, line) => add(sum, line.baseMinor), 0);
    if (!eligibleSubtotal || eligibleSubtotal < coupon.minEligibleMinor) throw new RangeError('Coupon ineligible');
    const amount = saving(eligibleSubtotal, coupon.discount, coupon.maxDiscountMinor);
    discounts = allocate(amount, eligible);
  } else {
    discounts = new Map(baseLines.map((line) => {
      const selected = campaignForLine(line, campaigns);
      return [line.key, selected?.amount ?? 0];
    }));
  }
  const resultLines = baseLines.map((line) => ({
    key: line.key, baseMinor: line.baseMinor,
    catalogMrpSavingsMinor: line.catalogMrpSavingsMinor,
    promotionDiscountMinor: coupon ? 0 : discounts.get(line.key),
    couponDiscountMinor: coupon ? discounts.get(line.key) : 0,
    effectiveLineTotalMinor: line.baseMinor - discounts.get(line.key),
    campaignId: coupon ? null : campaignForLine(line, campaigns)?.campaign.id ?? null,
  }));
  const totalMinor = resultLines.reduce((sum, line) => add(sum, line.effectiveLineTotalMinor), 0);
  return { pricingVersion: 2, baseSubtotalMinor, catalogMrpSavingsMinor, totalMinor,
    promotionDiscountMinor: coupon ? 0 : baseSubtotalMinor - totalMinor,
    couponDiscountMinor: coupon ? baseSubtotalMinor - totalMinor : 0,
    couponId: coupon?.id ?? null, lines: resultLines };
}
module.exports = { money, add, saving, targetMatches, campaignForLine, allocate, quote };
