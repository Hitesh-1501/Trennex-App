'use strict';
const c = require('./marketing-core');
const { BannerError } = require('./banner-validation');
const { target, discount } = require('./campaign-validation');
function create(value) {
  const data = c.object(value, ['operationId', 'expectedRevision', 'label', 'target', 'discount',
    'startAt', 'endAt', 'minEligibleMinor', 'maxDiscountMinor',
    'globalLimit', 'perUserLimit']);
  c.operation(data.operationId); c.revision(data.expectedRevision, true);
  return { ...data, label: c.text(data.label, 1, 120), target: target(data.target),
    discount: discount(data.discount), ...c.schedule(data.startAt, data.endAt),
    minEligibleMinor: c.integer(data.minEligibleMinor ?? 0, 0, 1000000000),
    maxDiscountMinor: data.maxDiscountMinor == null ? null
      : c.integer(data.maxDiscountMinor, 1, 1000000000),
    globalLimit: c.integer(data.globalLimit, 1, 1000000),
    perUserLimit: c.integer(data.perUserLimit, 1, 1000) };
}
function update(value) {
  const data = c.object(value, ['operationId', 'couponId', 'expectedRevision', 'active',
    'endAt', 'globalLimit', 'perUserLimit']);
  c.operation(data.operationId); c.id(data.couponId); c.revision(data.expectedRevision);
  if (data.active !== undefined && typeof data.active !== 'boolean') throw new BannerError();
  if (data.endAt !== undefined) c.instant(data.endAt);
  if (data.globalLimit !== undefined) c.integer(data.globalLimit, 1, 1000000);
  if (data.perUserLimit !== undefined) c.integer(data.perUserLimit, 1, 1000);
  if (Object.keys(data).length <= 3) throw new BannerError();
  return data;
}
function archive(value) {
  const data = c.object(value, ['operationId', 'couponId', 'expectedRevision']);
  c.operation(data.operationId); c.id(data.couponId); c.revision(data.expectedRevision);
  return data;
}
function list(value) {
  const data = c.list(value);
  if (data.status !== undefined && !['DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED'].includes(data.status)) throw new BannerError();
  if (data.active !== undefined && typeof data.active !== 'boolean') throw new BannerError();
  return data;
}
function validate(value) {
  const data = c.object(value, ['code', 'cart']);
  if (typeof data.code !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(data.code)) throw new BannerError();
  if (!Array.isArray(data.cart) || data.cart.length < 1 || data.cart.length > 50) throw new BannerError();
  return { code: data.code.toUpperCase(), cart: data.cart.map((line) => {
    const item = c.object(line, ['productId', 'variantId', 'quantity']);
    return { productId: c.id(item.productId), variantId: c.id(item.variantId),
      quantity: c.integer(item.quantity, 1, 10) };
  }) };
}
module.exports = { create, update, archive, list, validate };
