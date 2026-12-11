'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const banners = require('./banner-callables');
const media = require('../media/media-callables');
const { listAdminBannerDestinations } = require('../catalog/banner-destinations');
const { hasActiveMedia } = require('./banner-references');

async function main() {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator required');
  initializeApp({ projectId: 'demo-trennex', storageBucket: 'demo-trennex.firebasestorage.app' });
  const db = getFirestore();
  const uid = `banner-admin-${randomUUID().slice(0, 8)}`;
  const auth = { verifyIdToken: async () => ({ uid, trennexRole: 'admin' }),
    getUser: async () => ({ disabled: false, customClaims: { trennexRole: 'admin' } }) };
  const services = { db, auth, bucket: getStorage().bucket() };
  for (let i = 0; i < 4; i += 1) {
    await db.doc(`banners/bnr_legacy_c62_${i}`).set({ schemaVersion: 1,
      title: `Legacy ${i}`, subtitle: '', active: true, placement: 'HOME_HERO',
      sortOrder: i, image: { storagePath: `catalog/banners/legacy_${i}.png`,
        url: 'https://example.test/banner.png', altText: `Legacy ${i}` },
      actionType: 'DISPLAY_ONLY' });
  }
  const legacyBefore = (await db.collection('banners').get()).size;
  const request = (data) => ({ data, auth: { uid, token: { trennexRole: 'admin' } },
    rawRequest: { headers: { authorization: 'Bearer test-token' } } });
  const grant = db.doc(`adminRoleGrants/${uid}`);
  await grant.set({ targetUid: uid, version: 1, active: true,
    operationState: 'SUCCEEDED', scopes: ['promotions'] });
  const denied = { ...services, auth: { ...auth,
    verifyIdToken: async () => ({ uid, trennexRole: 'admin' }) } };
  await grant.update({ scopes: ['catalog'] });
  await assert.rejects(banners.listAdminBanners(request({}), denied), { code: 'permission-denied' });
  await grant.update({ scopes: ['promotions'] });
  const assetId = `med_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  await db.doc(`mediaAssets/${assetId}`).set({ status: 'APPROVED', revision: 1,
    createdAt: Timestamp.now(), displayName: 'Banner image', altText: 'Banner image',
    normalizedName: 'banner image', contentType: 'image/webp',
    full: { storagePath: `catalog/media/${assetId}/full.webp` },
    thumbnail: { storagePath: `catalog/media/${assetId}/thumb.webp` } });
  assert.equal((await media.listAdminApprovedBannerMedia(request({}), services))
    .result.items.some((item) => item.id === assetId), true);
  await assert.rejects(media.listAdminMedia(request({}), services), { code: 'permission-denied' });
  await assert.rejects(media.listAdminApprovedMedia(request({}), services), { code: 'permission-denied' });
  const draft = { operationId: randomUUID(), expectedRevision: 0, title: 'Banner',
    subtitle: 'Staging preview', altText: 'A copper collection', mediaAssetId: assetId,
    placement: 'HOME_HERO', destination: { type: 'DISPLAY_ONLY' }, sortOrder: 20,
    startAt: null, endAt: null };
  const saved = await banners.saveAdminBanner(request(draft), services);
  assert.equal(saved.result.banner.status, 'DRAFT');
  assert.deepEqual(await banners.saveAdminBanner(request(draft), services), saved);
  await assert.rejects(banners.saveAdminBanner(request({ ...draft, title: 'Changed' }), services),
    { code: 'already-exists' });
  const bannerId = saved.result.banner.id;
  // With no active v2 banners, simultaneous publications must still serialize.
  const competing = await Promise.all([0, 1].map((index) =>
    banners.saveAdminBanner(request({ ...draft, operationId: randomUUID(),
      title: `Competing ${index}` }), services)));
  const attempts = await Promise.allSettled(competing.map((item) =>
    banners.publishAdminBanner(request({ operationId: randomUUID(),
      bannerId: item.result.banner.id, expectedRevision: 1 }), services)));
  assert.equal(attempts.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter((item) => item.status === 'rejected').length, 1);
  assert.equal(attempts.find((item) => item.status === 'rejected').reason.code, 'resource-exhausted');
  const winner = attempts.find((item) => item.status === 'fulfilled').value.result.banner;
  assert.equal((await db.doc('marketingBannerCapacity/homeHero').get()).data().revision, 1);
  await banners.setAdminBannerActive(request({ operationId: randomUUID(),
    bannerId: winner.id, expectedRevision: winner.revision, active: false }), services);
  const unapprovedDraft = await banners.saveAdminBanner(request({ ...draft,
    operationId: randomUUID(), mediaAssetId: 'med_missing1234567890123456' }), services);
  await assert.rejects(banners.publishAdminBanner(request({ operationId: randomUUID(),
    bannerId: unapprovedDraft.result.banner.id, expectedRevision: 1 }), services),
  { code: 'failed-precondition' });
  const promotionDraft = await banners.saveAdminBanner(request({ ...draft,
    operationId: randomUUID(), destination: { type: 'PROMOTION', id: 'campaign-next' } }), services);
  await assert.rejects(banners.publishAdminBanner(request({ operationId: randomUUID(),
    bannerId: promotionDraft.result.banner.id, expectedRevision: 1 }), services),
  { code: 'failed-precondition' });
  const productId = `prd_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  await db.doc(`products/${productId}`).set({ status: 'ACTIVE', availability: 'OUT_OF_STOCK' });
  await db.doc('categories/cat_banner_eligible').set({ name: 'Banner category', active: true });
  await db.doc('brands/brd_banner_eligible').set({ name: 'Banner brand', active: true });
  assert.equal((await listAdminBannerDestinations(request({ type: 'CATEGORY' }), services))
    .result.items.some((item) => item.id === 'cat_banner_eligible'), true);
  assert.equal((await listAdminBannerDestinations(request({ type: 'BRAND' }), services))
    .result.items.some((item) => item.id === 'brd_banner_eligible'), true);
  assert.equal((await listAdminBannerDestinations(request({ type: 'PRODUCT' }), services))
    .result.items.some((item) => item.id === productId), false);
  await grant.update({ scopes: ['catalog'] });
  await assert.rejects(listAdminBannerDestinations(request({ type: 'CATEGORY' }), services),
    { code: 'permission-denied' });
  await grant.update({ scopes: ['promotions'] });
  const stockDraft = await banners.saveAdminBanner(request({ ...draft,
    operationId: randomUUID(), destination: { type: 'PRODUCT', id: productId } }), services);
  await assert.rejects(banners.publishAdminBanner(request({ operationId: randomUUID(),
    bannerId: stockDraft.result.banner.id, expectedRevision: 1 }), services),
  { code: 'failed-precondition' });
  assert.equal((await banners.getAdminBanner(request({ bannerId }), services)).result.banner.id, bannerId);
  assert.equal((await banners.listAdminBanners(request({ status: 'DRAFT' }), services))
    .result.items.some((item) => item.id === bannerId), true);
  const publicBefore = await banners.getHomeMarketing(request({}), services);
  assert.equal(publicBefore.result.banners.some((item) => item.id === bannerId), false);
  const publish = { operationId: randomUUID(), bannerId, expectedRevision: 1 };
  const published = await banners.publishAdminBanner(request(publish), services);
  assert.equal(published.result.banner.status, 'PUBLISHED');
  assert.deepEqual(await banners.publishAdminBanner(request(publish), services), published);
  assert.equal((await banners.reconcileAdminMarketingOperation(request({
    operationId: publish.operationId }), services)).result.state, 'COMMITTED');
  assert.equal((await banners.getHomeMarketing(request({}), services)).result.banners
    .some((item) => item.id === bannerId), true);
  assert.equal(await db.runTransaction((tx) => hasActiveMedia(tx, db, assetId)), true);
  const sixth = await banners.saveAdminBanner(request({ ...draft,
    operationId: randomUUID(), sortOrder: 21 }), services);
  await assert.rejects(banners.publishAdminBanner(request({ operationId: randomUUID(),
    bannerId: sixth.result.banner.id, expectedRevision: 1 }), services),
  { code: 'resource-exhausted' });
  await db.doc(`mediaAssets/${assetId}`).update({ status: 'ARCHIVED' });
  assert.equal((await banners.getHomeMarketing(request({}), services)).result.banners
    .some((item) => item.id === bannerId), false);
  await db.doc(`mediaAssets/${assetId}`).update({ status: 'APPROVED' });
  const concurrent = await Promise.allSettled([
    banners.setAdminBannerActive(request({ operationId: randomUUID(), bannerId,
      expectedRevision: 2, active: false }), services),
    banners.setAdminBannerActive(request({ operationId: randomUUID(), bannerId,
      expectedRevision: 2, active: false }), services),
  ]);
  assert.equal(concurrent.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(concurrent.filter((item) => item.status === 'rejected').length, 1);
  const disabled = concurrent.find((item) => item.status === 'fulfilled').value;
  assert.equal(disabled.result.banner.active, false);
  assert.equal(await db.runTransaction((tx) => hasActiveMedia(tx, db, assetId)), false);
  await assert.rejects(banners.archiveAdminBanner(request({ operationId: randomUUID(),
    bannerId, expectedRevision: 1 }), services), { code: 'aborted' });
  const archived = await banners.archiveAdminBanner(request({ operationId: randomUUID(),
    bannerId, expectedRevision: 3 }), services);
  assert.equal(archived.result.banner.status, 'ARCHIVED');
  await assert.rejects(banners.saveAdminBanner(request({ ...draft, operationId: randomUUID(),
    bannerId, expectedRevision: 4 }), services), { code: 'failed-precondition' });
  await grant.update({ active: false, version: 2 });
  await assert.rejects(banners.getAdminBanner(request({ bannerId }), services),
    { code: 'permission-denied' });
  assert.equal((await db.doc(`adminAuditLogs/${publish.operationId}`).get()).exists, true);
  assert.equal((await db.doc(`marketingOperationResults/${publish.operationId}`).get()).exists, true);
  // Existing v1 documents remain untouched by all v2 operations.
  assert.equal((await db.collection('banners').get()).size, legacyBefore);
  console.log('Banner emulator integration passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
