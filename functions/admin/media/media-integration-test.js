'use strict';

const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const sharp = require('sharp');
const { sha256 } = require('./media-processing');
const { cleanupExpired, stableId } = require('./media-repository');
const { inspectLegacy } = require('./legacy-media-inspect');
const { backfillProposal } = require('./legacy-media-inspect');
const { page: backfillPage, verifyAll } = require('./legacy-media-backfill');
const media = require('./media-callables');
const catalog = require('../catalog/catalog-callables');
const products = require('../catalog/product-callables');

async function main() {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_STORAGE_EMULATOR_HOST,
    'Firestore and Storage emulators are required.');
  initializeApp({ projectId: 'demo-trennex',
    storageBucket: 'demo-trennex.firebasestorage.app' });
  const db = getFirestore();
  const bucket = getStorage().bucket();
  const claims = { uid: 'media-admin', trennexRole: 'admin' };
  const auth = { verifyIdToken: async () => claims,
    getUser: async () => ({ disabled: false, customClaims: { trennexRole: 'admin' } }) };
  const services = { db, bucket, auth };
  const request = (data, uid = 'media-admin') => ({ data,
    auth: { uid, token: { trennexRole: 'admin' } },
    rawRequest: { headers: { authorization: 'Bearer test-token' } } });
  const grantRef = db.doc('adminRoleGrants/media-admin');
  await grantRef.set({ targetUid: 'media-admin', version: 1, active: true,
    operationState: 'SUCCEEDED', scopes: ['media', 'catalog'] });
  const bytes = await sharp({ create: { width: 20, height: 16, channels: 4,
    background: '#b66b42' } }).png().toBuffer();
  const beginInput = { operationId: 'media-begin-0001', contentType: 'image/png',
    byteLength: bytes.length, sha256: sha256(bytes), displayName: 'Copper image' };
  const begun = await media.beginAdminMediaUpload(request(beginInput), services);
  assert.deepEqual(await media.beginAdminMediaUpload(request(beginInput), services), begun);
  await assert.rejects(media.beginAdminMediaUpload(request({ ...beginInput,
    displayName: 'Changed name' }), services), { code: 'already-exists' });
  const ticket = begun.result;
  assert.match(ticket.storagePath, /^admin-media\/pending\/media-admin\//);
  await bucket.file(ticket.storagePath).save(bytes, { resumable: false,
    metadata: { contentType: 'image/png', metadata: {
      uploadId: ticket.uploadId, sha256: beginInput.sha256,
      grantVersion: String(ticket.grantVersion) } } });
  const [meta] = await bucket.file(ticket.storagePath).getMetadata();
  const pending = await media.listAdminPendingMediaUploads(request({}), services);
  assert.equal(pending.result.items[0].objectGeneration, String(meta.generation));
  assert.equal(pending.result.items[0].beginOperationId, beginInput.operationId);
  assert.equal(pending.result.items[0].grantVersion, ticket.grantVersion);
  const finalizeInput = { operationId: 'media-finalize-0001', uploadId: ticket.uploadId,
    objectGeneration: String(meta.generation), altText: 'Copper image' };
  const results = await Promise.allSettled([
    media.finalizeAdminMediaUpload(request(finalizeInput), services),
    media.finalizeAdminMediaUpload(request(finalizeInput), services),
  ]);
  const successful = results.filter((item) => item.status === 'fulfilled');
  assert.ok(successful.length >= 1);
  const finalized = successful[0].value;
  successful.forEach((item) => assert.deepEqual(item.value, finalized));
  results.filter((item) => item.status === 'rejected')
    .forEach((item) => assert.equal(item.reason.code, 'aborted'));
  assert.equal(finalized.result.state, 'COMMITTED');
  assert.deepEqual(await media.finalizeAdminMediaUpload(request(finalizeInput), services), finalized);
  const assetId = finalized.result.asset.id;
  assert.equal((await media.getAdminMediaOperationStatus(request({
    operationId: finalizeInput.operationId }), services)).result.state, 'COMMITTED');
  assert.equal((await db.doc(`mediaAssets/${assetId}`).get()).data().status, 'APPROVED');
  assert.equal((await db.doc(`adminAuditLogs/${finalizeInput.operationId}`).get()).exists, true);
  assert.equal((await db.doc(`mediaOperationResults/${finalizeInput.operationId}`).get()).exists, true);
  assert.equal((await media.listAdminMedia(request({ status: 'APPROVED' }), services))
    .result.items[0].id, assetId);
  assert.equal((await media.listAdminApprovedMedia(request({}), services))
    .result.items[0].id, assetId);

  await db.doc('catalogMigration/c4').set({ state: 'READY', schemaVersion: 1 });
  const category = await catalog.saveAdminCategory(request({ operationId: 'media-cat-0001',
    patch: { name: 'Media Category', sortOrder: 1, iconMediaAssetId: assetId } }), services);
  assert.equal(category.result.category.icon.storagePath,
    `catalog/media/${assetId}/thumb.webp`);
  const brand = await catalog.saveAdminBrand(request({ operationId: 'media-brand-0001',
    patch: { name: 'Media Brand', sortOrder: 1, logoMediaAssetId: assetId } }), services);
  assert.equal(brand.result.brand.id, 'media-brand');
  assert.equal((await db.doc('brands/media-brand').get()).data().logo.storagePath,
    `catalog/media/${assetId}/thumb.webp`);
  assert.equal((await catalog.listAdminBrands(request({}), services)).result.items[0].logo.storagePath,
    `catalog/media/${assetId}/thumb.webp`);

  await db.doc('catalogCounters/legacyId').set({ next: 80001 });
  const product = await products.saveAdminProduct(request({ operationId: 'media-product-0001',
    patch: { name: 'Media product', categoryId: 'media-category', brandId: 'media-brand',
      approvedMediaAssetIds: [assetId] } }), services);
  assert.equal(product.result.product.thumbnail.storagePath,
    `catalog/media/${assetId}/full.webp`);
  const variant = await products.saveAdminVariant(request({ operationId: 'media-variant-0001',
    productId: product.result.product.id,
    patch: { sku: 'MEDIA-001', name: 'Standard', priceMinor: 100, mrpMinor: 120,
      sortOrder: 1,
      approvedMediaAssetId: assetId } }), services);
  assert.equal(variant.result.variant.image.storagePath,
    `catalog/media/${assetId}/full.webp`);

  const archiveInput = { operationId: 'media-archive-0001', assetId, expectedRevision: 1 };
  const archived = await media.archiveAdminMedia(request(archiveInput), services);
  assert.equal(archived.result.asset.status, 'ARCHIVED');
  assert.deepEqual(await media.archiveAdminMedia(request(archiveInput), services), archived);
  assert.equal((await db.doc('categories/media-category').get()).data().icon.url,
    category.result.category.icon.url);
  assert.equal((await db.doc(`products/${product.result.product.id}`).get()).data().thumbnail.url,
    product.result.product.thumbnail.url);
  await assert.rejects(catalog.saveAdminCategory(request({ operationId: 'media-cat-0002',
    patch: { name: 'Other Category', sortOrder: 2, iconMediaAssetId: assetId } }), services),
  { code: 'failed-precondition' });
  assert.equal((await media.listAdminApprovedMedia(request({}), services)).result.items.length, 0);
  await grantRef.update({ active: false });
  await assert.rejects(media.beginAdminMediaUpload(request({ ...beginInput,
    operationId: 'media-begin-0002' }), services), { code: 'permission-denied' });
  const expiredId = 'upl_expired_media_test';
  const expiredPath = `admin-media/pending/media-admin/${expiredId}/original`;
  await db.doc(`mediaUploadTickets/${expiredId}`).set({ uid: 'media-admin', path: expiredPath,
    state: 'REJECTED', expiresAt: new Date(0) });
  await bucket.file(expiredPath).save(bytes, { resumable: false });
  const partialAssetId = stableId('med', 'media-admin', expiredId);
  const partialPath = `catalog/media/${partialAssetId}/full.webp`;
  await bucket.file(partialPath).save(bytes, { resumable: false });
  assert.equal((await cleanupExpired(db, bucket)).items[0].action, 'WOULD_CLEAN');
  assert.equal((await bucket.file(expiredPath).exists())[0], true);
  assert.equal((await cleanupExpired(db, bucket, { dryRun: false })).items[0].action,
    'CLEANED');
  assert.equal((await bucket.file(expiredPath).exists())[0], false);
  assert.equal((await bucket.file(partialPath).exists())[0], false);
  assert.equal((await bucket.file(`catalog/media/${assetId}/full.webp`).exists())[0], true);
  assert.equal((await db.doc(`mediaCleanupAudit/${expiredId}`).get()).exists, true);
  assert.equal((await cleanupExpired(db, bucket, { dryRun: false })).items.length, 0);
  const legacyPath = 'catalog/categories/legacy-media-test.png';
  await bucket.file(legacyPath).save(bytes, { resumable: false,
    metadata: { contentType: 'image/png' } });
  await db.doc('categories/legacy-media-test').set({ icon: { storagePath: legacyPath,
    url: 'https://example.invalid/legacy.png' } });
  const inspected = await inspectLegacy(db, bucket, { source: 'categories', limit: 25 });
  const legacy = inspected.records.find((entry) => entry.sourcePath === 'categories/legacy-media-test');
  assert.equal(legacy.status, 'INVALID_REFERENCE');
  assert.equal(inspected.dryRun, true);
  const legacyUrl = `http://10.0.2.2:9199/v0/b/${bucket.name}/o/${encodeURIComponent(legacyPath)}?alt=media`;
  await db.doc('categories/legacy-media-test').set({ icon: { storagePath: legacyPath,
    url: legacyUrl, altText: 'Legacy copper image' } });
  const verified = await inspectLegacy(db, bucket, { source: 'categories', limit: 25 });
  const proposal = backfillProposal(verified);
  assert.equal(proposal.ready, true);
  assert.equal(proposal.entries.length, 1);
  assert.equal(proposal.entries[0].sha256, sha256(bytes));
  const manifest = { schemaVersion: 1, projectId: 'demo-trennex', entries: proposal.entries };
  const run = (apply = false) => backfillPage(db, bucket, { projectId: 'demo-trennex',
    manifest, apply, confirmation: apply ? 'BACKFILL-LEGACY-MEDIA:demo-trennex' : '' });
  assert.equal((await run()).mode, 'DRY_RUN');
  const changed = structuredClone(manifest);
  changed.entries[0].sha256 = '0'.repeat(64);
  assert.equal((await backfillPage(db, bucket, { projectId: 'demo-trennex',
    manifest: changed })).unmatched.length, 1);
  await db.doc('categories/legacy-media-test').update({ 'icon.altText': 'Changed after review' });
  assert.equal((await run(true)).mode, 'HELD');
  await db.doc('categories/legacy-media-test').update({ 'icon.altText': 'Legacy copper image' });
  assert.equal((await run(true)).applied, 1);
  const registered = await db.doc(`mediaAssets/${proposal.entries[0].assetId}`).get();
  assert.equal(registered.get('origin'), 'LEGACY_APPROVED');
  assert.equal(registered.get('full.url'), legacyUrl);
  let remaining = 4;
  while (remaining-- > 0) {
    const step = await run(true);
    if (step.next === null) break;
  }
  assert.equal((await run(true)).mode, 'ALREADY_COMPLETE');
  assert.deepEqual((await verifyAll(db, bucket, { projectId: 'demo-trennex',
    manifest })).issues, []);
  await grantRef.update({ active: true });
  const reused = await catalog.saveAdminCategory(request({ operationId: 'media-legacy-cat-0001',
    patch: { name: 'Legacy media reuse', sortOrder: 3,
      iconMediaAssetId: proposal.entries[0].assetId } }), services);
  const reusedDoc = await db.doc(`categories/${reused.result.category.id}`).get();
  assert.equal(reusedDoc.get('icon.url'), legacyUrl);
  assert.equal(reusedDoc.get('icon.storagePath'), legacyPath);
  console.log('C5.2 media emulator integration passed');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
