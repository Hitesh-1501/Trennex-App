'use strict';

const v = require('./catalog-validation');

const STATUS = Object.freeze(['DRAFT', 'ACTIVE', 'ARCHIVED']);
const PRICE_MAX = 1_000_000_000_000;

function text(value, max, empty = false) {
  if (typeof value !== 'string' || value !== value.trim() || value.length > max
      || (!empty && !value.length) || /[\u0000-\u001f]/.test(value)) {
    throw new v.CatalogError('invalid-argument');
  }
  return value;
}

function flag(value) {
  if (typeof value !== 'boolean') throw new v.CatalogError('invalid-argument');
  return value;
}

function boundedMap(value, maxPairs, keyMax, valueMax) {
  v.object(value, Object.keys(value || {}));
  const entries = Object.entries(value);
  if (entries.length > maxPairs) throw new v.CatalogError('invalid-argument');
  for (const [key, item] of entries) {
    text(key, keyMax);
    if (!/^[A-Za-z0-9][A-Za-z0-9 _-]*$/.test(key)
        || ['__proto__', 'constructor', 'prototype'].includes(key.toLowerCase())) {
      throw new v.CatalogError('invalid-argument');
    }
    text(item, valueMax);
  }
  return value;
}

function tags(value) {
  if (!Array.isArray(value) || value.length > 20) throw new v.CatalogError('invalid-argument');
  value.forEach((tag) => text(tag, 40));
  if (new Set(value.map((tag) => tag.toLowerCase())).size !== value.length) {
    throw new v.CatalogError('invalid-argument');
  }
  return value;
}

function price(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > PRICE_MAX) {
    throw new v.CatalogError('invalid-argument');
  }
  return value;
}

function sku(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new v.CatalogError('invalid-argument');
  }
  return value.toUpperCase();
}

function mediaRef(value, variant = false) {
  v.object(value, variant ? ['sourceProductId', 'sourceVariantId'] : ['sourceProductId']);
  v.identifier(value.sourceProductId);
  if (variant && value.sourceVariantId !== undefined) v.identifier(value.sourceVariantId);
  return value;
}

function listProducts(data) {
  v.object(data, ['limit', 'cursor', 'status', 'categoryId', 'brandId', 'order', 'searchPrefix']);
  const limit = data.limit ?? 25;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25) throw new v.CatalogError('invalid-argument');
  if (data.status !== undefined && !STATUS.includes(data.status)) throw new v.CatalogError('invalid-argument');
  if (data.categoryId !== undefined) v.identifier(data.categoryId);
  if (data.brandId !== undefined) v.identifier(data.brandId);
  if (data.categoryId && data.brandId) throw new v.CatalogError('invalid-argument');
  const order = data.order ?? (data.searchPrefix === undefined ? 'updatedDesc' : 'nameAsc');
  if (!['updatedDesc', 'nameAsc'].includes(order)) throw new v.CatalogError('invalid-argument');
  if ((data.categoryId || data.brandId) && (!data.status || order !== 'updatedDesc')) {
    throw new v.CatalogError('invalid-argument');
  }
  if (data.searchPrefix !== undefined) {
    text(data.searchPrefix, 80);
    if (data.searchPrefix !== v.normalizedName(data.searchPrefix)
        || order !== 'nameAsc' || data.categoryId || data.brandId) {
      throw new v.CatalogError('invalid-argument');
    }
  }
  if (data.cursor !== undefined && (typeof data.cursor !== 'string'
      || data.cursor.length < 1 || data.cursor.length > 2048)) throw new v.CatalogError('invalid-argument');
  return { limit, cursor: data.cursor, status: data.status,
    categoryId: data.categoryId, brandId: data.brandId, order,
    searchPrefix: data.searchPrefix };
}

function getProduct(data) {
  v.object(data, ['productId']);
  return { productId: v.identifier(data.productId) };
}

function saveProduct(data) {
  v.object(data, ['productId', 'expectedRevision', 'operationId', 'patch']);
  const productId = data.productId === undefined ? undefined : v.identifier(data.productId);
  v.operationId(data.operationId);
  if (productId) v.revision(data.expectedRevision);
  else if (data.expectedRevision !== undefined) throw new v.CatalogError('invalid-argument');
  const fields = ['name', 'shortDescription', 'description', 'categoryId', 'brandId',
    'tags', 'shippingInformation', 'warrantyInformation', 'returnPolicy',
    'specifications', 'featured', 'newArrival', 'sortOrder', 'approvedMediaRef',
    'approvedMediaAssetIds', 'productType', 'simpleVariant'];
  const patch = v.object(data.patch, fields);
  if (!Object.keys(patch).length || (!productId && patch.name === undefined)) {
    throw new v.CatalogError('invalid-argument');
  }
  if (patch.name !== undefined) v.name(patch.name);
  if (patch.shortDescription !== undefined) text(patch.shortDescription, 350, true);
  if (patch.description !== undefined) v.description(patch.description);
  if (patch.categoryId !== undefined) v.identifier(patch.categoryId);
  if (patch.brandId !== undefined) v.identifier(patch.brandId);
  if (patch.tags !== undefined) tags(patch.tags);
  for (const field of ['shippingInformation', 'warrantyInformation', 'returnPolicy']) {
    if (patch[field] !== undefined) text(patch[field], 500, true);
  }
  if (patch.specifications !== undefined) boundedMap(patch.specifications, 30, 80, 250);
  if (patch.featured !== undefined) flag(patch.featured);
  if (patch.newArrival !== undefined) flag(patch.newArrival);
  if (patch.sortOrder !== undefined) v.sortOrder(patch.sortOrder);
  if (patch.productType !== undefined && !['SIMPLE', 'VARIABLE'].includes(patch.productType)) {
    throw new v.CatalogError('invalid-argument');
  }
  if (patch.simpleVariant !== undefined) {
    v.object(patch.simpleVariant, ['sku', 'priceMinor', 'mrpMinor']);
    patch.simpleVariant.sku = sku(patch.simpleVariant.sku);
    price(patch.simpleVariant.priceMinor);
    price(patch.simpleVariant.mrpMinor);
    if (patch.simpleVariant.mrpMinor < patch.simpleVariant.priceMinor) {
      throw new v.CatalogError('invalid-argument');
    }
  }
  if ((!productId && patch.productType === 'SIMPLE' && !patch.simpleVariant)
      || (!productId && patch.productType !== 'SIMPLE' && patch.simpleVariant)
      || (patch.productType === 'VARIABLE' && patch.simpleVariant)) {
    throw new v.CatalogError('invalid-argument');
  }
  if (patch.approvedMediaRef !== undefined) mediaRef(patch.approvedMediaRef);
  if (patch.approvedMediaAssetIds !== undefined) {
    if (patch.approvedMediaRef !== undefined || !Array.isArray(patch.approvedMediaAssetIds)
        || patch.approvedMediaAssetIds.length < 1 || patch.approvedMediaAssetIds.length > 20
        || new Set(patch.approvedMediaAssetIds).size !== patch.approvedMediaAssetIds.length) {
      throw new v.CatalogError('invalid-argument');
    }
    patch.approvedMediaAssetIds.forEach(v.identifier);
  }
  return { productId, expectedRevision: data.expectedRevision,
    operationId: data.operationId, patch };
}

function productTransition(data) {
  v.object(data, ['productId', 'expectedRevision', 'operationId']);
  return { productId: v.identifier(data.productId), expectedRevision: v.revision(data.expectedRevision),
    operationId: v.operationId(data.operationId) };
}

function listVariants(data) {
  v.object(data, ['productId', 'limit', 'cursor', 'active']);
  const productId = v.identifier(data.productId);
  const limit = data.limit ?? 25;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new v.CatalogError('invalid-argument');
  if (data.active !== undefined) flag(data.active);
  if (data.cursor !== undefined && (typeof data.cursor !== 'string'
      || data.cursor.length < 1 || data.cursor.length > 2048)) throw new v.CatalogError('invalid-argument');
  return { productId, limit, cursor: data.cursor, active: data.active };
}

function getVariant(data) {
  v.object(data, ['productId', 'variantId']);
  return { productId: v.identifier(data.productId), variantId: v.identifier(data.variantId) };
}

function saveVariant(data) {
  v.object(data, ['productId', 'variantId', 'expectedRevision', 'operationId', 'patch']);
  const productId = v.identifier(data.productId);
  const variantId = data.variantId === undefined ? undefined : v.identifier(data.variantId);
  v.operationId(data.operationId);
  if (variantId) v.revision(data.expectedRevision);
  else if (data.expectedRevision !== undefined) throw new v.CatalogError('invalid-argument');
  const patch = v.object(data.patch,
    ['sku', 'name', 'attributes', 'priceMinor', 'mrpMinor', 'sortOrder',
      'approvedMediaRef', 'approvedMediaAssetId']);
  if (!Object.keys(patch).length || (!variantId && ['sku', 'name', 'priceMinor', 'mrpMinor', 'sortOrder']
    .some((field) => patch[field] === undefined))) throw new v.CatalogError('invalid-argument');
  if (patch.sku !== undefined) patch.sku = sku(patch.sku);
  if (patch.name !== undefined) v.name(patch.name);
  if (patch.attributes !== undefined) boundedMap(patch.attributes, 30, 40, 120);
  if (patch.priceMinor !== undefined) price(patch.priceMinor);
  if (patch.mrpMinor !== undefined) price(patch.mrpMinor);
  if (patch.priceMinor !== undefined && patch.mrpMinor !== undefined
      && patch.mrpMinor < patch.priceMinor) throw new v.CatalogError('invalid-argument');
  if (patch.sortOrder !== undefined) v.sortOrder(patch.sortOrder);
  if (patch.approvedMediaRef !== undefined) mediaRef(patch.approvedMediaRef, true);
  if (patch.approvedMediaAssetId !== undefined) {
    if (patch.approvedMediaRef !== undefined) throw new v.CatalogError('invalid-argument');
    v.identifier(patch.approvedMediaAssetId);
  }
  return { productId, variantId, expectedRevision: data.expectedRevision,
    operationId: data.operationId, patch };
}

function variantActive(data) {
  v.object(data, ['productId', 'variantId', 'expectedRevision', 'operationId', 'active']);
  return { productId: v.identifier(data.productId), variantId: v.identifier(data.variantId),
    expectedRevision: v.revision(data.expectedRevision), operationId: v.operationId(data.operationId),
    active: flag(data.active) };
}

module.exports = { STATUS, PRICE_MAX, text, flag, boundedMap, tags, price, sku,
  mediaRef, listProducts, getProduct, saveProduct, productTransition,
  listVariants, getVariant, saveVariant, variantActive };
