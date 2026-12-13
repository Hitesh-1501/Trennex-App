'use strict';
const { HttpsError } = require('firebase-functions/v2/https');
const { FieldValue, FieldPath } = require('firebase-admin/firestore');
const { quantities } = require('../inventory/inventory-model');
const { BannerError } = require('./banner-validation');
const v = require('./coupon-validation');
const coupon = require('./coupon-repository');
const campaign = require('./campaign-repository');
const pricing = require('./pricing');
const c = require('./marketing-core');
const checkoutPricing = require('./checkout-pricing');
const cardPricing = require('./public-card-pricing');

async function getCheckoutQuote(request, services) {
  if (!request?.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in to review checkout.');
  let cart;
  try {
    const data = c.object(request.data, ['cart']);
    if (!Array.isArray(data.cart) || data.cart.length < 1 || data.cart.length > 50) throw new Error();
    cart = data.cart.map((raw) => {
      const line = c.object(raw, ['productId', 'variantId', 'quantity']);
      return { productId: c.id(line.productId), variantId: c.id(line.variantId),
        quantity: c.integer(line.quantity, 1, 10) };
    });
    if (new Set(cart.map((line) => `${line.productId}:${line.variantId}`)).size !== cart.length) {
      throw new Error();
    }
  } catch { throw new HttpsError('invalid-argument', 'Invalid checkout cart.'); }
  return services.db.runTransaction(async (tx) => {
    const lines = [];
    for (const item of cart) {
      const product = await tx.get(services.db.doc(`products/${item.productId}`));
      const variant = await tx.get(services.db.doc(`products/${item.productId}/variants/${item.variantId}`));
      const inventory = await tx.get(services.db.doc(`inventory/${item.variantId}`));
      let stock;
      try { stock = inventory.exists ? quantities(inventory.data(), item.variantId) : null; }
      catch { stock = null; }
      if (!product.exists || product.data().status !== 'ACTIVE'
          || !variant.exists || variant.data().active !== true
          || !stock || stock.productId !== item.productId
          || stock.available < item.quantity || stock.onHand < item.quantity) {
        throw new HttpsError('failed-precondition', 'A cart item is no longer available.');
      }
      lines.push({ product: { id: item.productId,
        categoryId: product.data().categoryId, brandId: product.data().brandId },
      variantId: item.variantId, quantity: item.quantity,
      unitPriceMinor: variant.data().priceMinor, unitMrpMinor: variant.data().mrpMinor,
      available: true, productActive: true, variantActive: true });
    }
    const { quote, campaigns } = await checkoutPricing.select(tx, services.db, request.auth.uid, lines);
    const byId = new Map(campaigns.map((item) => [item.id, item]));
    return { schemaVersion: 1, result: { ...quote,
      lines: quote.lines.map((line) => ({ ...line,
        campaignLabel: line.campaignId ? byId.get(line.campaignId)?.label ?? null : null,
        campaignEndAt: line.campaignId ? byId.get(line.campaignId)?.endAt ?? null : null })),
      serverTime: new Date().toISOString(), validUntil: new Date(Date.now() + 60000).toISOString() } };
  });
}

async function validateCoupon(request, services) {
  if (!request?.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in to check a coupon.');
  let input;
  try { input = v.validate(request.data); }
  catch { throw new HttpsError('invalid-argument', 'Invalid coupon request.'); }
  const uid = request.auth.uid;
  try {
    return await services.db.runTransaction(async (tx) => {
      const day = new Date().toISOString().slice(0, 10);
      const quotaRef = services.db.doc(`couponValidationQuotas/${uid}_${day}`);
      const quota = await tx.get(quotaRef);
      const count = quota.exists ? quota.data().count : 0;
      if (!Number.isSafeInteger(count) || count < 0 || count >= 20) {
        throw new BannerError('resource-exhausted');
      }
      const selection = await coupon.lookup(tx, services.db, input.code, uid);
      const lines = [];
      if (selection) {
        for (const item of input.cart) {
          const product = await tx.get(services.db.doc(`products/${item.productId}`));
          const variant = await tx.get(services.db.doc(`products/${item.productId}/variants/${item.variantId}`));
          const inventory = await tx.get(services.db.doc(`inventory/${item.variantId}`));
          if (!product.exists || !variant.exists || !inventory.exists) { lines.length = 0; break; }
          let stock;
          try { stock = quantities(inventory.data(), item.variantId); } catch { lines.length = 0; break; }
          if (stock.productId !== item.productId || stock.available < item.quantity) {
            lines.length = 0; break;
          }
          lines.push({ product: { id: item.productId,
            categoryId: product.data().categoryId, brandId: product.data().brandId },
          variantId: item.variantId, quantity: item.quantity, unitPriceMinor: variant.data().priceMinor,
          unitMrpMinor: variant.data().mrpMinor,
          available: true, productActive: product.data().status === 'ACTIVE',
          variantActive: variant.data().active === true });
        }
      }
      let quote = null;
      if (selection && lines.length === input.cart.length) {
        try { quote = pricing.quote(lines, [], { id: selection.id, ...selection.data }); }
        catch { /* Same generic invalid response as an unknown code. */ }
      }
      tx.set(quotaRef, { count: count + 1, updatedAt: FieldValue.serverTimestamp() });
      const previewExpiry = new Date(Math.min(Date.now() + 60000,
        selection?.data.endAt?.toMillis?.() ?? Number.POSITIVE_INFINITY)).toISOString();
      return { schemaVersion: 1, result: quote
        ? { eligible: true, baseSubtotalMinor: quote.baseSubtotalMinor,
          totalMinor: quote.totalMinor, discountMinor: quote.couponDiscountMinor,
          validUntil: previewExpiry }
        : { eligible: false } };
    });
  } catch (error) {
    if (error instanceof BannerError && error.code === 'resource-exhausted') {
      throw new HttpsError('resource-exhausted', 'Coupon checks are temporarily limited.');
    }
    throw new HttpsError('unavailable', 'Coupon check is temporarily unavailable.');
  }
}
async function listPromotionProducts(request, services) {
  try {
    const data = c.object(request?.data ?? {}, ['limit', 'cursor', 'campaignId']);
    const limit = c.integer(data.limit ?? 12, 1, 12);
    const campaignId = data.campaignId === undefined ? null : c.id(data.campaignId);
    const session = { uid: 'public', grantVersion: 0 };
    const last = c.parseCursor(session, { limit, campaignId }, data.cursor);
    const now = Date.now();
    const snapshots = new Map();
    const read = (ref) => {
      if (!snapshots.has(ref.path)) snapshots.set(ref.path, ref.get());
      return snapshots.get(ref.path);
    };
    const campaigns = (await campaign.publicActive(services.db, now, read))
      .filter((item) => campaignId === null || item.id === campaignId);
    let query = services.db.collection('products').orderBy(FieldPath.documentId());
    if (last) query = query.startAfter(last);
    const snap = await query.limit(limit + 1).get();
    const eligible = snap.docs.slice(0, limit)
      .filter((doc) => doc.data().status === 'ACTIVE')
      .filter((doc) => ['IN_STOCK', 'LOW_STOCK'].includes(doc.data().availability)
        && campaigns.some((item) => pricing.targetMatches(item.target, {
          id: doc.id, categoryId: doc.data().categoryId, brandId: doc.data().brandId })));
    return { schemaVersion: 1, result: { productIds: eligible.map((doc) => doc.id),
      prices: eligible.map((doc) => cardPricing.cardPrice(doc.id, doc.data(), campaigns, now))
        .filter(Boolean), serverTime: new Date(now).toISOString(),
      ...(snap.size > limit
        ? { nextCursor: c.cursor(session, { limit, campaignId }, snap.docs[limit - 1].id) } : {}) } };
  } catch (error) {
    if (error instanceof BannerError) {
      throw new HttpsError('invalid-argument', 'Invalid promotion product request.');
    }
    throw new HttpsError('unavailable', 'Promotion products are temporarily unavailable.');
  }
}
async function getPublicCampaignQuote(request, services) {
  let productId;
  let variantId;
  try {
    const data = c.object(request?.data, ['productId', 'variantId']);
    productId = c.id(data.productId);
    variantId = c.id(data.variantId);
  } catch { throw new HttpsError('invalid-argument', 'Invalid product price request.'); }
  const now = Date.now();
  const [product, variant, inventory] = await Promise.all([
    services.db.doc(`products/${productId}`).get(),
    services.db.doc(`products/${productId}/variants/${variantId}`).get(),
    services.db.doc(`inventory/${variantId}`).get(),
  ]);
  let stock;
  try { stock = inventory.exists ? quantities(inventory.data(), variantId) : null; }
  catch { stock = null; }
  if (!product.exists || product.data().status !== 'ACTIVE'
      || !variant.exists || variant.data().active !== true
      || !stock || stock.productId !== productId || stock.available < 1 || stock.onHand < 1) {
    throw new HttpsError('failed-precondition', 'Product price is unavailable.');
  }
  try {
    const snapshots = new Map();
    const read = (ref) => {
      if (!snapshots.has(ref.path)) snapshots.set(ref.path, ref.get());
      return snapshots.get(ref.path);
    };
    const active = await campaign.publicActive(services.db, now, read,
      { id: productId, categoryId: product.data().categoryId,
        brandId: product.data().brandId });
    const result = pricing.quote([{ product: { id: productId,
      categoryId: product.data().categoryId, brandId: product.data().brandId },
    variantId, quantity: 1, unitPriceMinor: variant.data().priceMinor,
    unitMrpMinor: variant.data().mrpMinor, available: true,
    productActive: true, variantActive: true }], active);
    const byId = new Map(active.map((item) => [item.id, item]));
    return { schemaVersion: 1, result: { pricingVersion: result.pricingVersion,
      baseSubtotalMinor: result.baseSubtotalMinor,
      catalogMrpSavingsMinor: result.catalogMrpSavingsMinor,
      promotionDiscountMinor: result.promotionDiscountMinor,
      totalMinor: result.totalMinor,
      lines: result.lines.map((line) => ({ key: line.key, baseMinor: line.baseMinor,
        catalogMrpSavingsMinor: line.catalogMrpSavingsMinor,
        promotionDiscountMinor: line.promotionDiscountMinor,
        effectiveLineTotalMinor: line.effectiveLineTotalMinor,
        campaignId: line.campaignId,
        campaignLabel: line.campaignId ? byId.get(line.campaignId)?.label ?? null : null,
        campaignEndAt: line.campaignId ? byId.get(line.campaignId)?.endAt ?? null : null })),
      serverTime: new Date(now).toISOString(),
      validUntil: new Date(Math.min(now + 60000,
        ...result.lines.map((line) => line.campaignId
          ? Date.parse(byId.get(line.campaignId)?.endAt) || Number.POSITIVE_INFINITY
          : Number.POSITIVE_INFINITY))).toISOString() } };
  } catch {
    throw new HttpsError('unavailable', 'Product price is temporarily unavailable.');
  }
}
module.exports = { validateCoupon, listPromotionProducts, getCheckoutQuote,
  getPublicCampaignQuote };
