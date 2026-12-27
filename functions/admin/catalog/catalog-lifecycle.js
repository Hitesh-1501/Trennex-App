'use strict';

const { CatalogError, normalizedName, slugFromName } = require('./catalog-validation');
const { price, text, sku } = require('./product-validation');

function approvedImage(image) {
  if (!image || typeof image !== 'object' || typeof image.storagePath !== 'string'
      || image.storagePath.length > 512
      || !(/^(?:catalog\/products\/[A-Za-z0-9_./-]+|catalog\/media\/med_[a-f0-9]{24}\/(?:full|thumb)\.webp)$/.test(image.storagePath))
      || image.storagePath.split('/').some((part) => !part || part === '.' || part === '..')
      || !/\.(?:jpg|jpeg|png|webp)$/i.test(image.storagePath)
      || typeof image.url !== 'string' || image.url.length > 2048
      || !image.url.startsWith('https://')
      || typeof image.altText !== 'string' || image.altText.length > 200) {
    throw new CatalogError('failed-precondition');
  }
  return { storagePath: image.storagePath, url: image.url,
    altText: image.altText, sortOrder: Number.isSafeInteger(image.sortOrder) ? image.sortOrder : 1 };
}

function mediaFromProduct(source) {
  const thumbnail = approvedImage(source.thumbnail);
  const images = Array.isArray(source.images) && source.images.length > 0
    && source.images.length <= 20 ? source.images.map(approvedImage) : [thumbnail];
  return { thumbnail, images };
}

function productAfter(before, patch, id, legacyId, now) {
  const name = patch.name ?? before?.name;
  if (!name) throw new CatalogError('failed-precondition');
  const categoryId = patch.categoryId ?? before?.categoryId ?? null;
  const brandId = patch.brandId ?? before?.brandId ?? null;
  const after = { ...(before || {}), schemaVersion: 1, legacyId,
    productType: before?.productType ?? patch.productType ?? 'VARIABLE',
    slug: before?.slug ?? slugFromName(name), normalizedName: normalizedName(name), name,
    status: before?.status ?? 'DRAFT', categoryId, brandId,
    categoryPath: categoryId ? [categoryId] : [],
    shortDescription: patch.shortDescription ?? before?.shortDescription ?? '',
    description: patch.description ?? before?.description ?? '',
    tags: patch.tags ?? before?.tags ?? [],
    searchTerms: [...new Set([...normalizedName(name).split(' '),
      ...(patch.tags ?? before?.tags ?? []).map((tag) => tag.toLowerCase())])].slice(0, 25),
    shippingInformation: patch.shippingInformation ?? before?.shippingInformation ?? '',
    warrantyInformation: patch.warrantyInformation ?? before?.warrantyInformation ?? '',
    returnPolicy: patch.returnPolicy ?? before?.returnPolicy ?? '',
    specifications: patch.specifications ?? before?.specifications ?? {},
    featured: patch.featured ?? before?.featured ?? false,
    newArrival: patch.newArrival ?? before?.newArrival ?? false,
    sortOrder: patch.sortOrder ?? before?.sortOrder ?? 0,
    thumbnail: patch.media?.thumbnail ?? before?.thumbnail ?? null,
    images: patch.media?.images ?? before?.images ?? [],
    currency: 'INR', revision: (before?.revision || 0) + 1,
    createdAt: before?.createdAt ?? now, updatedAt: now,
    ratingAverage: before?.ratingAverage ?? 0,
    ratingCount: before?.ratingCount ?? 0, reviewCount: before?.reviewCount ?? 0,
    ...(before?.verifiedReviewRating !== undefined
      ? { verifiedReviewRating: before.verifiedReviewRating } : {}),
    ...(before?.verifiedReviewRatingInitialized !== undefined
      ? { verifiedReviewRatingInitialized: before.verifiedReviewRatingInitialized } : {}),
    minPriceMinor: before?.minPriceMinor ?? null,
    maxPriceMinor: before?.maxPriceMinor ?? null,
    minMrpMinor: before?.minMrpMinor ?? null,
    discountPercent: before?.discountPercent ?? 0,
    availability: before?.availability ?? 'OUT_OF_STOCK',
    publishedAt: before?.publishedAt ?? null,
  };
  return after;
}

function variantAfter(before, patch, productId, now) {
  const priceMinor = patch.priceMinor ?? before?.priceMinor;
  const mrpMinor = patch.mrpMinor ?? before?.mrpMinor;
  price(priceMinor);
  price(mrpMinor);
  if (mrpMinor < priceMinor) throw new CatalogError('invalid-argument');
  return { ...(before || {}), schemaVersion: 1, productId,
    sku: sku(patch.sku ?? before?.sku), name: patch.name ?? before?.name,
    attributes: patch.attributes ?? before?.attributes ?? {},
    priceMinor, mrpMinor, currency: 'INR',
    image: patch.media ?? before?.image ?? null,
    active: before?.active ?? false,
    sortOrder: patch.sortOrder ?? before?.sortOrder ?? 0,
    revision: (before?.revision || 0) + 1,
    createdAt: before?.createdAt ?? now, updatedAt: now };
}

function derivedFromVariants(variants, inventory) {
  const active = variants.filter((variant) => variant.active);
  if (!active.length) return { minPriceMinor: null, maxPriceMinor: null,
    minMrpMinor: null, discountPercent: 0, availability: 'OUT_OF_STOCK' };
  for (const item of active) {
    price(item.priceMinor);
    price(item.mrpMinor);
    if (item.mrpMinor < item.priceMinor) throw new CatalogError('failed-precondition');
    const stock = inventory.get(item.id);
    if (!stock || stock.productId !== item.productId || stock.variantId !== item.id
        || !Number.isSafeInteger(stock.available) || stock.available < 0) {
      throw new CatalogError('failed-precondition');
    }
  }
  const cheapest = active.reduce((min, current) => current.priceMinor < min.priceMinor ? current : min);
  const totalStock = active.reduce((sum, item) => sum + inventory.get(item.id).available, 0);
  if (!Number.isSafeInteger(totalStock)) throw new CatalogError('failed-precondition');
  return { minPriceMinor: cheapest.priceMinor,
    maxPriceMinor: Math.max(...active.map((item) => item.priceMinor)),
    minMrpMinor: Math.min(...active.map((item) => item.mrpMinor)),
    discountPercent: Math.round((1 - cheapest.priceMinor / cheapest.mrpMinor) * 1000) / 10,
    availability: totalStock > 10 ? 'IN_STOCK' : totalStock > 0 ? 'LOW_STOCK' : 'OUT_OF_STOCK' };
}

function publishable(product, activeCount) {
  if (product.productType === 'SIMPLE' && activeCount !== 1) {
    throw new CatalogError('failed-precondition');
  }
  if (product.status === 'ARCHIVED' || !product.categoryId || !product.brandId
      || !product.name || !product.shortDescription || !product.description
      || !product.shippingInformation || !product.returnPolicy || !activeCount
      || !Number.isSafeInteger(product.legacyId) || product.legacyId < 1
      || product.legacyId > 2147483647 || !Number.isSafeInteger(product.minPriceMinor)
      || product.minPriceMinor < 1) throw new CatalogError('failed-precondition');
  mediaFromProduct(product);
  text(product.shortDescription, 350);
  text(product.description, 2000);
  text(product.shippingInformation, 500);
  text(product.returnPolicy, 500);
}

module.exports = { approvedImage, mediaFromProduct, productAfter, variantAfter,
  derivedFromVariants, publishable };
