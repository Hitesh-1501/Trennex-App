'use strict';
const c = require('./marketing-core');
const { BannerError } = require('./banner-validation');
const KINDS = ['FLASH_SALE', 'SEASONAL', 'STANDARD'];
const TARGETS = ['PRODUCT', 'CATEGORY', 'BRAND'];
function target(value) {
  const data = c.object(value, ['type', 'ids']);
  if (!TARGETS.includes(data.type) || !Array.isArray(data.ids)
      || data.ids.length < 1 || data.ids.length > 20) throw new BannerError();
  const ids = data.ids.map(c.id);
  if (new Set(ids).size !== ids.length) throw new BannerError();
  return { type: data.type, ids };
}
function discount(value) {
  const data = c.object(value, ['type', 'valueMinorOrBps']);
  if (!['PERCENT_BPS', 'FIXED_PER_ITEM'].includes(data.type)) throw new BannerError();
  return { type: data.type, valueMinorOrBps: c.integer(data.valueMinorOrBps, 1,
    data.type === 'PERCENT_BPS' ? 10000 : 1000000000) };
}
function save(value) {
  const data = c.object(value, ['operationId', 'campaignId', 'expectedRevision', 'label',
    'kind', 'target', 'discount', 'priority', 'startAt', 'endAt', 'minEligibleMinor', 'maxDiscountMinor']);
  c.operation(data.operationId);
  if (data.campaignId !== undefined) c.id(data.campaignId);
  c.revision(data.expectedRevision, data.campaignId === undefined);
  if (!KINDS.includes(data.kind)) throw new BannerError();
  const result = { ...data, label: c.text(data.label, 1, 120), target: target(data.target),
    discount: discount(data.discount), priority: c.integer(data.priority, 0, 100),
    minEligibleMinor: c.integer(data.minEligibleMinor ?? 0, 0, 1000000000),
    maxDiscountMinor: data.maxDiscountMinor === null || data.maxDiscountMinor === undefined
      ? null : c.integer(data.maxDiscountMinor, 1, 1000000000),
    ...c.schedule(data.startAt, data.endAt) };
  if (result.kind === 'FLASH_SALE' && (!result.startAt || !result.endAt)) {
    throw new BannerError();
  }
  return result;
}
function transition(value, active = false) {
  const data = c.object(value, active
    ? ['operationId', 'campaignId', 'expectedRevision', 'active']
    : ['operationId', 'campaignId', 'expectedRevision']);
  c.operation(data.operationId); c.id(data.campaignId); c.revision(data.expectedRevision);
  if (active && typeof data.active !== 'boolean') throw new BannerError();
  return data;
}
function list(value) {
  const data = c.list(value);
  if (data.status !== undefined && !['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(data.status)) throw new BannerError();
  if (data.active !== undefined && typeof data.active !== 'boolean') throw new BannerError();
  return data;
}
function get(value) { const data = c.object(value, ['campaignId']); return { campaignId: c.id(data.campaignId) }; }
module.exports = { save, transition, list, get, target, discount };
