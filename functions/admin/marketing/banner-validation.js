'use strict';

class BannerError extends Error {
  constructor(code = 'invalid-argument') { super(code); this.code = code; }
}

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const OPERATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TYPES = ['PRODUCT', 'CATEGORY', 'BRAND', 'DISPLAY_ONLY', 'PROMOTION'];

function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some((key) => !keys.includes(key))) throw new BannerError();
  return value;
}
function id(value) {
  if (typeof value !== 'string' || !ID.test(value)) throw new BannerError();
  return value;
}
function operation(value) {
  if (typeof value !== 'string' || !OPERATION.test(value)) throw new BannerError();
  return value;
}
function text(value, min, max) {
  if (typeof value !== 'string' || value.trim().length < min || value.length > max) throw new BannerError();
  return value.trim();
}
function instant(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
      || !Number.isFinite(Date.parse(value))
      || new Date(value).toISOString().slice(0, 19) !== value.slice(0, 19)) {
    throw new BannerError();
  }
  return value;
}
function destination(value) {
  const data = object(value, ['type', 'id']);
  if (!TYPES.includes(data.type)) throw new BannerError();
  if (data.type === 'DISPLAY_ONLY') {
    if (data.id !== undefined) throw new BannerError();
    return { type: data.type };
  }
  return { type: data.type, id: id(data.id) };
}
function list(value) {
  const data = object(value ?? {}, ['status', 'active', 'placement', 'limit', 'cursor']);
  if (data.status !== undefined && !['DRAFT', 'PUBLISHED', 'ARCHIVED', 'LEGACY_ACTIVE'].includes(data.status)) throw new BannerError();
  if (data.active !== undefined && typeof data.active !== 'boolean') throw new BannerError();
  if (data.placement !== undefined && data.placement !== 'HOME_HERO') throw new BannerError();
  const limit = data.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new BannerError();
  if (data.cursor !== undefined && (typeof data.cursor !== 'string' || data.cursor.length > 2048)) throw new BannerError();
  return { ...data, limit };
}
function get(value) { const data = object(value, ['bannerId']); return { bannerId: id(data.bannerId) }; }
function save(value) {
  const data = object(value, ['operationId', 'bannerId', 'expectedRevision', 'title', 'subtitle',
    'mediaAssetId', 'altText', 'placement', 'destination', 'sortOrder', 'startAt', 'endAt']);
  operation(data.operationId);
  if (data.bannerId !== undefined) id(data.bannerId);
  if (!Number.isSafeInteger(data.expectedRevision) || data.expectedRevision < 0
      || (!data.bannerId && data.expectedRevision !== 0)) throw new BannerError();
  const title = text(data.title, 1, 120);
  const subtitle = data.subtitle === undefined ? '' : text(data.subtitle, 0, 240);
  const altText = text(data.altText, 1, 240);
  id(data.mediaAssetId);
  if (data.placement !== 'HOME_HERO' || !Number.isSafeInteger(data.sortOrder)
      || data.sortOrder < 0 || data.sortOrder > 999) throw new BannerError();
  const startAt = instant(data.startAt ?? null);
  const endAt = instant(data.endAt ?? null);
  if (startAt && endAt && Date.parse(startAt) >= Date.parse(endAt)) throw new BannerError();
  return { ...data, title, subtitle, altText, startAt, endAt,
    destination: destination(data.destination) };
}
function transition(value, active = false) {
  const data = object(value, active
    ? ['operationId', 'bannerId', 'expectedRevision', 'active']
    : ['operationId', 'bannerId', 'expectedRevision']);
  operation(data.operationId); id(data.bannerId);
  if (!Number.isSafeInteger(data.expectedRevision) || data.expectedRevision < 1
      || (active && typeof data.active !== 'boolean')) throw new BannerError();
  return data;
}
function reconcile(value) {
  const data = object(value, ['operationId']);
  return { operationId: operation(data.operationId) };
}
function empty(value) { object(value ?? {}, []); return {}; }

module.exports = { BannerError, object, id, list, get, save, transition, reconcile, empty };
