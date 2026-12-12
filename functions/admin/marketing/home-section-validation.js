'use strict';
const c = require('./marketing-core');
const { BannerError } = require('./banner-validation');
const TYPES = ['FEATURED_PRODUCTS', 'NEW_ARRIVALS', 'FLASH_SALES',
  'PROMOTIONAL_COLLECTION', 'CURATED_PRODUCTS'];
function save(value) {
  const data = c.object(value, ['operationId', 'sectionId', 'expectedRevision', 'title',
    'type', 'sortOrder', 'productIds', 'campaignId', 'startAt', 'endAt']);
  c.operation(data.operationId);
  if (data.sectionId !== undefined) c.id(data.sectionId);
  c.revision(data.expectedRevision, data.sectionId === undefined);
  if (!TYPES.includes(data.type)) throw new BannerError();
  if (!Array.isArray(data.productIds) || data.productIds.length > 12) throw new BannerError();
  const productIds = data.productIds.map(c.id);
  if (new Set(productIds).size !== productIds.length) throw new BannerError();
  if (data.campaignId != null) c.id(data.campaignId);
  if (data.type === 'FLASH_SALES' && !data.campaignId) throw new BannerError();
  if (data.type === 'FLASH_SALES' && productIds.length === 0) throw new BannerError();
  if (!['FLASH_SALES', 'PROMOTIONAL_COLLECTION'].includes(data.type) && data.campaignId) throw new BannerError();
  return { ...data, title: c.text(data.title, 1, 120),
    sortOrder: c.integer(data.sortOrder, 0, 999), productIds,
    campaignId: data.campaignId ?? null, ...c.schedule(data.startAt, data.endAt) };
}
function transition(value, active = false) {
  const data = c.object(value, active ? ['operationId', 'sectionId', 'expectedRevision', 'active']
    : ['operationId', 'sectionId', 'expectedRevision']);
  c.operation(data.operationId); c.id(data.sectionId); c.revision(data.expectedRevision);
  if (active && typeof data.active !== 'boolean') throw new BannerError();
  return data;
}
function list(value) {
  const data = c.list(value);
  if (data.status !== undefined && !['DRAFT', 'PUBLISHED', 'ARCHIVED',
    'LEGACY_ACTIVE', 'LEGACY_INACTIVE'].includes(data.status)) throw new BannerError();
  if (data.active !== undefined && typeof data.active !== 'boolean') throw new BannerError();
  return data;
}
function get(value) { const data = c.object(value, ['sectionId']); return { sectionId: c.id(data.sectionId) }; }
module.exports = { save, transition, list, get, TYPES };
