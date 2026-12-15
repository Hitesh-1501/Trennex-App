'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const api = require('./marketing-callables');
const banners = require('./banner-callables');
const coupons = require('./coupon-repository');
const pricing = require('./pricing');
const publicMarketing = require('./public-marketing');

async function main() {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Demo Firestore emulator required');
  initializeApp({ projectId: 'demo-trennex', storageBucket: 'demo-trennex.firebasestorage.app' });
  const db = getFirestore();
  const uid = `marketing-${randomUUID().slice(0, 8)}`;
  const auth = { verifyIdToken: async () => ({ uid, trennexRole: 'admin' }),
    getUser: async () => ({ disabled: false, customClaims: { trennexRole: 'admin' } }) };
  const services = { db, auth, bucket: getStorage().bucket() };
  const request = (data) => ({ data, auth: { uid, token: { trennexRole: 'admin' } },
    rawRequest: { headers: { authorization: 'Bearer demo-token' } } });
  const grant = db.doc(`adminRoleGrants/${uid}`);
  await grant.set({ targetUid: uid, version: 1, active: true,
    operationState: 'SUCCEEDED', scopes: ['promotions'] });
  const categoryId = `cat_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const productId = `prd_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
  await db.doc(`categories/${categoryId}`).set({ name: 'Demo category', active: true });
  await db.doc(`products/${productId}`).set({ name: 'Demo product', status: 'ACTIVE',
    availability: 'IN_STOCK', categoryId, featured: true, newArrival: true,
    minPriceMinor: 1000 });

  const campaignInput = (name) => ({ operationId: randomUUID(), expectedRevision: 0,
    label: name, kind: 'FLASH_SALE', target: { type: 'PRODUCT', ids: [productId] },
    discount: { type: 'PERCENT_BPS', valueMinorOrBps: 1000 }, priority: 7,
    startAt: new Date(Date.now() - 60_000).toISOString(),
    endAt: new Date(Date.now() + 3_600_000).toISOString(),
    minEligibleMinor: 0, maxDiscountMinor: null });
  await grant.update({ scopes: ['catalog'], version: 2 });
  await assert.rejects(api.listAdminCampaigns(request({}), services), { code: 'permission-denied' });
  await grant.update({ scopes: ['promotions'], version: 1 });
  const firstInput = campaignInput('First');
  const first = await api.saveAdminCampaign(request(firstInput), services);
  assert.deepEqual(await api.saveAdminCampaign(request(firstInput), services), first);
  await assert.rejects(api.saveAdminCampaign(request({ ...firstInput, label: 'Other' }), services),
    { code: 'already-exists' });
  const firstId = first.result.campaign.id;
  const publish = { operationId: randomUUID(), campaignId: firstId, expectedRevision: 1 };
  const emptyRace = (await api.saveAdminCampaign(request(campaignInput('Empty race')), services))
    .result.campaign;
  const emptyResults = await Promise.all([
    api.publishAdminCampaign(request(publish), services),
    api.publishAdminCampaign(request({ operationId: randomUUID(),
      campaignId: emptyRace.id, expectedRevision: 1 }), services),
  ]);
  const published = emptyResults[0];
  assert.equal((await db.doc('marketingCampaignCapacity/published').get()).data().revision, 2);
  assert.equal(published.result.campaign.status, 'PUBLISHED');
  assert.deepEqual(await api.publishAdminCampaign(request(publish), services), published);
  assert.equal((await banners.reconcileAdminMarketingOperation(request({
    operationId: publish.operationId }), services)).result.state, 'COMMITTED');
  assert.equal((await api.listAdminCampaigns(request({ status: 'PUBLISHED' }), services))
    .result.items.some((item) => item.id === firstId), true);

  // Seed the other 17 reviewed slots, then race two publishers against
  // the fixed capacity document. Only one may fill the twentieth slot.
  for (let i = 0; i < 17; i++) {
    await db.doc(`marketingCampaigns/cmp_seed_${i}`).set({ schemaVersion: 2,
      label: `Seed ${i}`, kind: 'STANDARD', status: 'PUBLISHED', active: true,
      target: { type: 'PRODUCT', ids: [productId] }, priority: 1,
      discount: { type: 'PERCENT_BPS', valueMinorOrBps: 100 },
      minEligibleMinor: 0, maxDiscountMinor: null, startAt: null, endAt: null, revision: 1 });
  }
  const drafts = await Promise.all([0, 1].map(async (i) =>
    (await api.saveAdminCampaign(request(campaignInput(`Race ${i}`)), services)).result.campaign));
  const raced = await Promise.allSettled(drafts.map((item) =>
    api.publishAdminCampaign(request({ operationId: randomUUID(), campaignId: item.id,
      expectedRevision: 1 }), services)));
  assert.equal(raced.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(raced.find((item) => item.status === 'rejected').reason.code, 'resource-exhausted');

  const couponInput = { operationId: randomUUID(), expectedRevision: 0, label: 'Demo coupon',
    target: { type: 'PRODUCT', ids: [productId] },
    discount: { type: 'FIXED_PER_ITEM', valueMinorOrBps: 500 },
    minEligibleMinor: 1000, maxDiscountMinor: 500, globalLimit: 1,
    perUserLimit: 1, startAt: null, endAt: null };
  const created = await api.createAdminCoupon(request(couponInput), services);
  assert.match(created.result.code, /^TN[A-F0-9]{32}$/);
  assert.deepEqual(await api.createAdminCoupon(request(couponInput), services), created);
  const couponId = created.result.coupon.id;
  assert.equal(JSON.stringify((await api.listAdminCoupons(request({}), services)).result).includes(created.result.code), false);
  assert.equal(JSON.stringify((await api.getAdminCoupon(request({ couponId }), services)).result)
    .includes(created.result.code), false);
  assert.equal(JSON.stringify((await db.doc(`adminAuditLogs/${couponInput.operationId}`).get()).data())
    .includes(created.result.code), false);
  const durableResult = (await db.doc(`marketingOperationResults/${couponInput.operationId}`).get()).data();
  assert.equal(JSON.stringify(durableResult).includes(created.result.code), false);
  const privateRecovery = (await db.doc(`marketingCouponRecoveryCodes/${couponInput.operationId}`).get()).data();
  assert.equal(privateRecovery.code, created.result.code);
  assert.equal(privateRecovery.couponCodeExpiresAt.toMillis()
    - (await db.doc(`coupons/${couponId}`).get()).data().createdAt.toMillis(), 86_400_000);
  assert.equal((await banners.reconcileAdminMarketingOperation(request({
    operationId: couponInput.operationId }), services)).result.result.code, created.result.code);
  await assert.rejects(banners.reconcileAdminMarketingOperation({
    data: { operationId: couponInput.operationId } }, services), { code: 'unauthenticated' });
  const activated = await api.updateAdminCoupon(request({ operationId: randomUUID(),
    couponId, expectedRevision: 1, active: true }), services);
  assert.equal(activated.result.coupon.status, 'ACTIVE');
  const variantId = `var_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
  await db.doc(`products/${productId}/variants/${variantId}`).set({ active: true,
    priceMinor: 1000, mrpMinor: 1200 });
  await db.doc(`inventory/${variantId}`).set({ productId, variantId,
    onHand: 2, reserved: 0, available: 2, lowStockThreshold: 1, revision: 1 });
  const publicQuote = (await publicMarketing.getPublicCampaignQuote({ data: {
    productId, variantId } }, services)).result;
  assert.equal(publicQuote.totalMinor, 900);
  assert.equal(publicQuote.lines[0].promotionDiscountMinor, 100);
  assert.equal(JSON.stringify(publicQuote).includes(created.result.code), false);
  assert.equal((await publicMarketing.getPublicCampaignQuote(request({
    productId, variantId }), services)).result.totalMinor, publicQuote.totalMinor);
  const couponCart = [{ productId, variantId, quantity: 1 }];
  const preview = (await publicMarketing.validateCoupon(request({ code: created.result.code,
    cart: couponCart }), services)).result;
  assert.equal(preview.eligible, true);
  assert.equal(preview.baseSubtotalMinor, 1000);
  assert.equal(preview.totalMinor, 500);
  assert.equal(preview.discountMinor, 500);
  assert.ok(Date.parse(preview.validUntil) <= Date.now() + 60000);
  assert.deepEqual((await publicMarketing.validateCoupon(request({ code: 'TN0000000000',
    cart: couponCart }), services)).result, { eligible: false });
  const selections = await Promise.all([0, 1].map(() => db.runTransaction((tx) =>
    coupons.lookup(tx, db, created.result.code, uid))));
  assert.equal(selections.every(Boolean), true);
  const redeemed = await Promise.allSettled([0, 1].map((i) => db.runTransaction(async (tx) => {
    const selected = await coupons.lookup(tx, db, created.result.code, uid);
    if (!selected) throw new Error('limit');
    return coupons.redeem(tx, db, selected, `order_demo_${i}`, uid, 500);
  })));
  assert.equal(redeemed.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal((await db.doc(`coupons/${couponId}`).get()).data().redeemedCount, 1);
  const committedOrder = redeemed.findIndex((item) => item.status === 'fulfilled');
  assert.equal(await db.runTransaction(async (tx) => {
    const snap = await tx.get(db.doc(`coupons/${couponId}`));
    return coupons.redeem(tx, db, { id: couponId,
      ref: db.doc(`coupons/${couponId}`), userRef: db.doc(`couponUserCounts/${couponId}_unused`),
      data: snap.data(), userCount: 1 }, `order_demo_${committedOrder}`, uid, 500);
  }), false);
  assert.equal(pricing.quote([{ product: { id: productId, categoryId }, variantId: 'var_demo',
    unitPriceMinor: 1000, quantity: 1, available: true, productActive: true,
    variantActive: true }], [], { id: couponId, ...activated.result.coupon }).totalMinor, 500);
  const perUserInput = { ...couponInput, operationId: randomUUID(), label: 'Per user',
    globalLimit: 2 };
  const perUserCoupon = await api.createAdminCoupon(request(perUserInput), services);
  await api.updateAdminCoupon(request({ operationId: randomUUID(),
    couponId: perUserCoupon.result.coupon.id, expectedRevision: 1, active: true }), services);
  await db.runTransaction(async (tx) => {
    const selection = await coupons.lookup(tx, db, perUserCoupon.result.code, uid);
    assert.ok(selection);
    await coupons.redeem(tx, db, selection, 'order_per_user_1', uid, 500);
  });
  assert.equal(await db.runTransaction((tx) => coupons.lookup(tx, db,
    perUserCoupon.result.code, uid)), null);
  await db.runTransaction(async (tx) => {
    const selection = await coupons.lookup(tx, db, perUserCoupon.result.code, 'other-user');
    assert.ok(selection);
    await coupons.redeem(tx, db, selection, 'order_per_user_2', 'other-user', 500);
  });
  assert.equal((await db.doc(`coupons/${perUserCoupon.result.coupon.id}`).get())
    .data().redeemedCount, 2);
  await db.doc(`marketingCouponRecoveryCodes/${couponInput.operationId}`).update({
    couponCodeExpiresAt: Timestamp.fromMillis(Date.now() - 1),
  });
  const expired = (await banners.reconcileAdminMarketingOperation(request({
    operationId: couponInput.operationId }), services)).result;
  assert.equal(expired.state, 'RECOVERY_EXPIRED');
  assert.deepEqual(expired.result, { coupon: created.result.coupon });
  assert.equal(JSON.stringify(expired).includes(created.result.code), false);
  assert.deepEqual((await banners.reconcileAdminMarketingOperation(request({
    operationId: couponInput.operationId }), services)).result, expired);
  await assert.rejects(api.createAdminCoupon(request(couponInput), services), {
    code: 'failed-precondition',
    message: /Coupon code recovery expired/,
    details: { reason: 'COUPON_RECOVERY_EXPIRED' },
  });
  assert.equal((await db.doc(`coupons/${couponId}`).get()).data().revision, 2);
  assert.equal((await db.doc(`couponCodes/${coupons.codeHash(created.result.code)}`).get()).data()
    .couponId, couponId);
  // Pre-policy records may still contain a code in their durable response. Never
  // disclose that field even when the private recovery record is expired or gone.
  await db.doc(`marketingOperationResults/${couponInput.operationId}`).update({
    response: { coupon: created.result.coupon, code: created.result.code },
  });
  const legacy = (await banners.reconcileAdminMarketingOperation(request({
    operationId: couponInput.operationId }), services)).result;
  assert.deepEqual(legacy, expired);
  await db.doc(`marketingCouponRecoveryCodes/${couponInput.operationId}`).delete();
  assert.deepEqual((await banners.reconcileAdminMarketingOperation(request({
    operationId: couponInput.operationId }), services)).result, expired);
  await assert.rejects(api.createAdminCoupon(request(couponInput), services), {
    code: 'failed-precondition',
  });

  for (let i = 0; i < 11; i++) await db.doc(`homeSections/legacy_${i}`).set({
    schemaVersion: 1, title: `Legacy ${i}`, type: 'FEATURED_PRODUCTS',
    active: true, sortOrder: i });
  const legacyList = (await api.listAdminHomeSections(request({}), services)).result;
  assert.equal(legacyList.legacyItems.length, 11);
  assert.equal((await api.getAdminHomeSection(request({ sectionId: 'legacy_0' }), services))
    .result.section.schemaVersion, 1);
  await assert.rejects(api.archiveAdminHomeSection(request({ operationId: randomUUID(),
    sectionId: 'legacy_0', expectedRevision: 1 }), services), { code: 'failed-precondition' });
  const section = (title) => ({ operationId: randomUUID(), expectedRevision: 0,
    title, type: 'FLASH_SALES', sortOrder: 100, campaignId: firstId,
    productIds: [productId], startAt: null, endAt: null });
  const sectionDrafts = await Promise.all(['One', 'Two'].map(async (title) =>
    (await api.saveAdminHomeSection(request(section(title)), services)).result.section));
  const sectionResults = await Promise.allSettled(sectionDrafts.map((item) =>
    api.publishAdminHomeSection(request({ operationId: randomUUID(), sectionId: item.id,
      expectedRevision: 1 }), services)));
  assert.equal(sectionResults.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(sectionResults.find((item) => item.status === 'rejected').reason.code, 'resource-exhausted');

  // A promotion banner can now point to the published campaign, never to a draft.
  const assetId = `med_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  await db.doc(`mediaAssets/${assetId}`).set({ status: 'APPROVED', revision: 1,
    createdAt: Timestamp.now(), displayName: 'Demo', altText: 'Demo',
    normalizedName: 'demo', contentType: 'image/webp',
    full: { storagePath: `catalog/media/${assetId}/full.webp` },
    thumbnail: { storagePath: `catalog/media/${assetId}/thumb.webp` } });
  const banner = await banners.saveAdminBanner(request({ operationId: randomUUID(),
    expectedRevision: 0, title: 'Sale', subtitle: '', altText: 'Sale image',
    mediaAssetId: assetId, placement: 'HOME_HERO',
    destination: { type: 'PROMOTION', id: firstId }, sortOrder: 1,
    startAt: null, endAt: null }), services);
  await banners.publishAdminBanner(request({ operationId: randomUUID(),
    bannerId: banner.result.banner.id, expectedRevision: 1 }), services);
  await assert.rejects(api.archiveAdminCampaign(request({ operationId: randomUUID(),
    campaignId: firstId, expectedRevision: 2 }), services), { code: 'failed-precondition' });
  const publicResult = await banners.getHomeMarketing(request({}), services);
  const guestHome = await banners.getHomeMarketing({ data: { productIds: [productId] } }, services);
  const signedHome = await banners.getHomeMarketing(request({ productIds: [productId] }), services);
  assert.deepEqual(guestHome.result.prices.map(({ validUntil, ...price }) => price),
    signedHome.result.prices.map(({ validUntil, ...price }) => price));
  assert.equal(guestHome.result.prices[0].effectiveMinor, 900);
  await assert.rejects(banners.getHomeMarketing({ data: {
    productIds: Array.from({ length: 101 }, (_, index) => `prd_${index}`) } }, services),
  { code: 'invalid-argument' });
  assert.ok(publicResult.result.banners.some((item) => item.destination?.id === firstId));
  assert.ok(publicResult.result.homeSections.length <= 12);
  assert.ok(publicResult.result.campaigns.length <= 20);
  assert.equal(publicResult.result.prices.find((item) => item.productId === productId)
    ?.effectiveMinor, 900);
  assert.equal(JSON.stringify(publicResult).includes(created.result.code), false);
  const promotionPage = (await publicMarketing.listPromotionProducts(request({ limit: 12 }), services))
    .result;
  assert.ok(promotionPage.productIds.includes(productId));
  assert.equal(promotionPage.prices.find((item) => item.productId === productId)
    ?.promotionDiscountMinor, 100);
  assert.equal(JSON.stringify(promotionPage).includes(created.result.code), false);
  assert.ok((await publicMarketing.listPromotionProducts(request({ limit: 12,
    campaignId: firstId }), services)).result.productIds.includes(productId));
  assert.deepEqual((await publicMarketing.listPromotionProducts(request({ limit: 12,
    campaignId: 'cmp_missing' }), services)).result.productIds, []);
  const disabledCampaign = await api.setAdminCampaignActive(request({
    operationId: randomUUID(), campaignId: firstId, expectedRevision: 2, active: false }), services);
  assert.equal(disabledCampaign.result.campaign.active, false);
  assert.equal((await banners.getHomeMarketing(request({}), services)).result.banners
    .some((item) => item.destination?.id === firstId), false);
  await api.setAdminCampaignActive(request({ operationId: randomUUID(),
    campaignId: firstId, expectedRevision: 3, active: true }), services);
  await banners.setAdminBannerActive(request({ operationId: randomUUID(),
    bannerId: banner.result.banner.id, expectedRevision: 2, active: false }), services);
  await assert.rejects(api.archiveAdminCampaign(request({ operationId: randomUUID(),
    campaignId: firstId, expectedRevision: 4 }), services), { code: 'failed-precondition' });
  const winningSection = sectionResults.find((item) => item.status === 'fulfilled').value.result.section;
  await api.archiveAdminHomeSection(request({ operationId: randomUUID(),
    sectionId: winningSection.id, expectedRevision: winningSection.revision }), services);
  assert.equal((await api.archiveAdminCampaign(request({ operationId: randomUUID(),
    campaignId: firstId, expectedRevision: 4 }), services)).result.campaign.status, 'ARCHIVED');
  await grant.update({ active: false, version: 2 });
  await assert.rejects(api.getAdminCampaign(request({ campaignId: firstId }), services),
    { code: 'permission-denied' });
  console.log('Marketing emulator integration passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
