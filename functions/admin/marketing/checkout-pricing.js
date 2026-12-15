'use strict';
const { HttpsError } = require('firebase-functions/v2/https');
const { BannerError } = require('./banner-validation');
const campaigns = require('./campaign-repository');
const coupons = require('./coupon-repository');
const pricing = require('./pricing');
const core = require('./marketing-core');

// All reads are made through the order transaction. A concurrent marketing edit
// therefore retries checkout instead of committing a stale discount.
async function select(tx, db, uid, lines, couponCode, now = Date.now()) {
  const published = await tx.get(db.collection('marketingCampaigns')
    .where('status', '==', 'PUBLISHED').limit(campaigns.MAX_PUBLISHED + 1));
  if (published.size > campaigns.MAX_PUBLISHED) {
    throw new HttpsError('failed-precondition', 'Marketing configuration is unavailable.');
  }
  const candidates = published.docs.filter((doc) => doc.data().active === true
    && core.inSchedule(doc.data(), now)
    && (doc.data().kind !== 'FLASH_SALE'
      || (doc.data().startAt && doc.data().endAt))
    && lines.some((line) => pricing.targetMatches(doc.data().target, line.product)));
  const targetPaths = [...new Set(candidates.flatMap((doc) => {
    const target = doc.data().target;
    const group = { PRODUCT: 'products', CATEGORY: 'categories', BRAND: 'brands' }[target?.type];
    if (!group || !Array.isArray(target.ids) || target.ids.length > 20) {
      throw new HttpsError('failed-precondition', 'Marketing configuration is unavailable.');
    }
    return target.ids.map((id) => `${group}/${id}`);
  }))];
  const targetSnaps = await Promise.all(targetPaths.map((path) => tx.get(db.doc(path))));
  const targets = new Map(targetPaths.map((path, index) => [path, targetSnaps[index]]));
  const activeCampaigns = candidates.filter((doc) => doc.data().target.ids.every((id) => {
    const type = doc.data().target.type;
    const group = { PRODUCT: 'products', CATEGORY: 'categories', BRAND: 'brands' }[type];
    const snap = targets.get(`${group}/${id}`);
    return snap?.exists && (type === 'PRODUCT'
      ? snap.data().status === 'ACTIVE'
        && ['IN_STOCK', 'LOW_STOCK'].includes(snap.data().availability)
      : snap.data().active === true);
  })).map((doc) => campaigns.dto(doc.id, doc.data()));
  let coupon = null;
  if (couponCode !== undefined) {
    if (typeof couponCode !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(couponCode)) {
      throw new HttpsError('invalid-argument', 'Invalid coupon code.');
    }
    coupon = await coupons.lookup(tx, db, couponCode, uid, now);
    if (!coupon) throw new HttpsError('failed-precondition', 'Coupon is unavailable or ineligible.');
  }
  try {
    return { quote: pricing.quote(lines, activeCampaigns,
      coupon ? { id: coupon.id, ...coupon.data } : null), coupon,
    campaigns: activeCampaigns };
  } catch (error) {
    if (error instanceof RangeError || error instanceof BannerError) {
      throw new HttpsError('failed-precondition', 'Promotion or coupon is no longer eligible.');
    }
    throw error;
  }
}

module.exports = { select };
