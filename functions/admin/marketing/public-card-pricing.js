'use strict';

const pricing = require('./pricing');

const MAX_HOME_PRODUCTS = 244;
const MAX_REQUESTED_PRODUCTS = 100;
function requestedProductIds(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)
      || Object.keys(data).some((key) => key !== 'productIds')) throw new RangeError('Invalid Home request');
  if (data.productIds === undefined) return [];
  const ids = data.productIds;
  if (!Array.isArray(ids) || ids.length > MAX_REQUESTED_PRODUCTS
      || ids.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id))
      || new Set(ids).size !== ids.length) throw new RangeError('Invalid Home product IDs');
  return ids;
}

function cardPrice(id, product, campaigns, now) {
  if (product?.status !== 'ACTIVE'
      || !['IN_STOCK', 'LOW_STOCK'].includes(product.availability)
      || !Number.isSafeInteger(product.minPriceMinor) || product.minPriceMinor < 1) return null;
  const line = { product: { id, categoryId: product.categoryId, brandId: product.brandId },
    variantId: 'card', quantity: 1, unitPriceMinor: product.minPriceMinor,
    available: true, variantActive: true, productActive: true };
  const result = pricing.quote([line], campaigns).lines[0];
  const selected = campaigns.find((item) => item.id === result.campaignId);
  return { productId: id, baseMinor: result.baseMinor,
    effectiveMinor: result.effectiveLineTotalMinor,
    promotionDiscountMinor: result.promotionDiscountMinor,
    campaignId: result.promotionDiscountMinor > 0 ? result.campaignId : null,
    validUntil: new Date(Math.min(now + 60000,
      selected?.endAt ? Date.parse(selected.endAt) : Number.POSITIVE_INFINITY)).toISOString() };
}

async function forHome(db, sections, campaigns, now, read, requested = []) {
  const ids = [...new Set([...sections.flatMap((section) => section.productIds), ...requested])];
  if (ids.length > MAX_HOME_PRODUCTS) throw new RangeError('Too many Home products');
  const docs = await Promise.all(ids.map((id) => read(db.doc(`products/${id}`))));
  return docs.map((doc, index) => doc.exists
    ? cardPrice(ids[index], doc.data(), campaigns, now) : null).filter(Boolean);
}

module.exports = { MAX_HOME_PRODUCTS, requestedProductIds, cardPrice, forHome };
