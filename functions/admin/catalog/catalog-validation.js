'use strict';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const OPERATION_ID = /^[A-Za-z0-9_-]{10,128}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

class CatalogError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some((key) => !keys.includes(key))) {
    throw new CatalogError('invalid-argument');
  }
  return value;
}

function identifier(value) {
  if (typeof value !== 'string' || !ID.test(value)) throw new CatalogError('invalid-argument');
  return value;
}

function operationId(value) {
  if (typeof value !== 'string' || !OPERATION_ID.test(value)) {
    throw new CatalogError('invalid-argument');
  }
  return value;
}

function revision(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new CatalogError('invalid-argument');
  return value;
}

function name(value) {
  if (typeof value !== 'string' || value !== value.trim() || value.length < 1
      || value.length > 120 || /[\u0000-\u001f]/.test(value)) {
    throw new CatalogError('invalid-argument');
  }
  return value;
}

function normalizedName(value) {
  return name(value).normalize('NFKC').toLocaleLowerCase('en-US').replace(/\s+/g, ' ');
}

function slug(value) {
  if (typeof value !== 'string' || value.length > 80 || !SLUG.test(value)) {
    throw new CatalogError('invalid-argument');
  }
  return value;
}

function slugFromName(value) {
  const derived = normalizedName(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return slug(derived);
}

function description(value) {
  if (typeof value !== 'string' || value.length > 2000) {
    throw new CatalogError('invalid-argument');
  }
  return value;
}

function sortOrder(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 1000000) {
    throw new CatalogError('invalid-argument');
  }
  return value;
}

function page(data, kind) {
  object(data, kind === 'category'
    ? ['limit', 'cursor', 'parentId', 'active'] : ['limit', 'cursor', 'active']);
  const limit = data.limit === undefined ? 25 : data.limit;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    throw new CatalogError('invalid-argument');
  }
  if (data.active !== undefined && typeof data.active !== 'boolean') {
    throw new CatalogError('invalid-argument');
  }
  if (data.parentId !== undefined && data.parentId !== null) identifier(data.parentId);
  if (data.cursor !== undefined && (typeof data.cursor !== 'string'
      || data.cursor.length < 1 || data.cursor.length > 2048)) {
    throw new CatalogError('invalid-argument');
  }
  return { limit, active: data.active, parentId: data.parentId, cursor: data.cursor };
}

function save(data, kind) {
  object(data, [kind === 'category' ? 'categoryId' : 'brandId', 'expectedRevision',
    'operationId', 'patch']);
  const id = data[kind === 'category' ? 'categoryId' : 'brandId'];
  if (id !== undefined) identifier(id);
  operationId(data.operationId);
  if (id === undefined && data.expectedRevision !== undefined) throw new CatalogError('invalid-argument');
  if (id !== undefined) revision(data.expectedRevision);
  const allowed = kind === 'category'
    ? ['name', 'description', 'sortOrder', 'parentId', 'iconSourceCategoryId',
      'iconMediaAssetId']
    : ['name', 'description', 'sortOrder', 'logoMediaAssetId'];
  const patch = object(data.patch, allowed);
  if (Object.keys(patch).length === 0) throw new CatalogError('invalid-argument');
  if (id === undefined && (patch.name === undefined || patch.sortOrder === undefined)) {
    throw new CatalogError('invalid-argument');
  }
  if (patch.name !== undefined) name(patch.name);
  if (patch.description !== undefined) description(patch.description);
  if (patch.sortOrder !== undefined) sortOrder(patch.sortOrder);
  if (patch.parentId !== undefined && patch.parentId !== null) identifier(patch.parentId);
  if (patch.iconSourceCategoryId !== undefined) identifier(patch.iconSourceCategoryId);
  if (patch.iconMediaAssetId !== undefined) {
    if (patch.iconSourceCategoryId !== undefined) throw new CatalogError('invalid-argument');
    identifier(patch.iconMediaAssetId);
  }
  if (patch.logoMediaAssetId !== undefined) identifier(patch.logoMediaAssetId);
  return { id, expectedRevision: data.expectedRevision, operationId: data.operationId, patch };
}

function setActive(data, kind) {
  object(data, [kind === 'category' ? 'categoryId' : 'brandId',
    'expectedRevision', 'operationId', 'active']);
  const id = identifier(data[kind === 'category' ? 'categoryId' : 'brandId']);
  revision(data.expectedRevision);
  operationId(data.operationId);
  if (typeof data.active !== 'boolean') throw new CatalogError('invalid-argument');
  return { id, expectedRevision: data.expectedRevision,
    operationId: data.operationId, active: data.active };
}

module.exports = { CatalogError, object, identifier, operationId, revision, name,
  normalizedName, slug, slugFromName, description, sortOrder, page, save, setActive };
