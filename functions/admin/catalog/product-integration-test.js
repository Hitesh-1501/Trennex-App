'use strict';

const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const api = require('./product-callables');
const categories = require('./catalog-callables');
const support = require('./catalog-support');
const { inventory, backfill } = require('./catalog-migration');
const { keyPath } = require('./catalog-keys');
const { variantIdFor } = require('./variant-repository');
const inventoryApi = require('../inventory/inventory-callables');

async function main() {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required.');
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const auth = { verifyIdToken: async () => ({ uid: 'catalog-admin', trennexRole: 'admin' }),
    getUser: async () => ({ disabled: false, customClaims: { trennexRole: 'admin' } }) };
  const request = (data) => ({ data, auth: { uid: 'catalog-admin', token: { trennexRole: 'admin' } },
    rawRequest: { headers: { authorization: 'Bearer demo-token' } } });
  const services = { auth, db };
  const grant = (active, scopes = ['catalog'], version = 1) => ({ targetUid: 'catalog-admin', active,
    operationState: 'SUCCEEDED', version, scopes });
  const image = { storagePath: 'catalog/products/seed.jpg',
    url: 'https://example.test/seed.jpg', altText: 'Source product' };
  await db.doc('adminRoleGrants/catalog-admin').set(grant(true));
  for (const id of ['source-cat', 'new-cat']) {
    await db.doc(`categories/${id}`).set({ schemaVersion: 1, slug: id,
      name: id, parentId: null, path: [id], level: 0, active: true, sortOrder: 1,
      icon: { storagePath: 'catalog/categories/icon.png',
        url: 'https://example.test/icon.png', altText: 'Category' } });
  }
  for (const id of ['source-brand', 'new-brand']) {
    await db.doc(`brands/${id}`).set({ schemaVersion: 1, slug: id,
      name: id, active: true, sortOrder: 1 });
  }
  await db.doc('products/source-product').set({ schemaVersion: 1, slug: 'source-product',
    legacyId: 101, name: 'Source Product', normalizedName: 'source product',
    status: 'ACTIVE', categoryId: 'source-cat', brandId: 'source-brand',
    thumbnail: image, images: [image], shortDescription: 'A source product',
    description: 'Source catalog description', shippingInformation: 'Delivery in 2 days',
    returnPolicy: '7-day return', sortOrder: 1, minPriceMinor: 100,
    updatedAt: Timestamp.now() });
  await db.doc('products/source-product/variants/source-variant').set({ schemaVersion: 1,
    productId: 'source-product', sku: 'SOURCE-SKU', name: 'Source Variant', active: true,
    priceMinor: 100, mrpMinor: 120, sortOrder: 1, image });
  await db.doc('inventory/source-variant').set({ schemaVersion: 1,
    productId: 'source-product', variantId: 'source-variant',
    onHand: 5, reserved: 0, available: 5, lowStockThreshold: 5 });

  await db.doc('products/source-product/variants/duplicate-variant').set({ schemaVersion: 1,
    productId: 'source-product', sku: 'source-sku', name: 'Duplicate', active: false,
    priceMinor: 100, mrpMinor: 120, sortOrder: 2 });
  await db.doc('inventory/duplicate-variant').set({ productId: 'source-product',
    variantId: 'duplicate-variant', onHand: 0, reserved: 0, available: 0 });
  const duplicate = await inventory(db);
  assert.ok(duplicate.report.issues.some((issue) => issue.includes('Duplicate variantSku')));
  await assert.rejects(backfill(db, duplicate.records, duplicate.report),
    { code: 'failed-precondition' });
  await db.doc('products/source-product/variants/duplicate-variant').delete();
  await db.doc('inventory/duplicate-variant').delete();
  await db.doc('inventory/source-variant').update({ available: 6 });
  const invalidStock = await inventory(db);
  assert.ok(invalidStock.report.issues.some((issue) => issue.includes('Invalid variant inventory')));
  await db.doc('inventory/source-variant').update({ available: 5 });

  const scan = await inventory(db);
  assert.equal(scan.report.maxLegacyId, 101);
  assert.equal(scan.report.missingRevisions.length, 6);
  assert.deepEqual(scan.report.issues, []);
  await assert.rejects(api.listAdminProducts(request({ limit: 1 }), services),
    { code: 'failed-precondition' });
  await db.doc('catalogMigration/c4').set({ schemaVersion: 99, state: 'READY' });
  await assert.rejects(backfill(db, scan.records, scan.report),
    { code: 'failed-precondition' });
  await db.doc('catalogMigration/c4').delete();
  await backfill(db, scan.records, scan.report);
  const references = await support.getAdminCatalogReferences(request({
    categoryIds: ['source-cat', 'missing-cat'], brandIds: ['source-brand'],
  }), services);
  assert.deepEqual(references.result.categories.map((item) => item.id), ['source-cat']);
  assert.deepEqual(references.result.brands.map((item) => item.id), ['source-brand']);
  assert.deepEqual((await support.reconcileAdminCatalogOperation(request({
    operationId: 'missing-operation-01',
  }), services)).result, { state: 'UNCONFIRMED' });
  assert.equal((await db.doc('catalogCounters/legacyId').get()).data().next, 102);
  const again = await inventory(db);
  await backfill(db, again.records, again.report);
  assert.deepEqual(again.report.issues, []);

  const create = { operationId: 'product-create-001', patch: {
    name: 'New Blue Shirt', categoryId: 'new-cat', brandId: 'new-brand',
    shortDescription: 'Comfortable blue shirt', description: 'A soft blue shirt for daily wear.',
    shippingInformation: 'Delivery in 2 days', returnPolicy: '7-day return',
    sortOrder: 2, approvedMediaRef: { sourceProductId: 'source-product' } } };
  await db.doc('catalogCounters/legacyId').update({ next: 101 });
  await assert.rejects(api.saveAdminProduct(request({ ...create, operationId: 'collision-op-01' }), services),
    { code: 'already-exists' });
  assert.equal((await db.doc('adminAuditLogs/collision-op-01').get()).exists, false);
  await db.doc('catalogCounters/legacyId').update({ next: 102 });
  const created = await api.saveAdminProduct(request(create), services);
  const id = created.result.product.id;
  assert.equal(created.result.product.status, 'DRAFT');
  assert.equal(created.result.product.legacyId, 102);
  assert.deepEqual(await api.saveAdminProduct(request(create), services), created);
  const otherAuth = { ...auth, verifyIdToken: async () => ({ uid: 'other-admin', trennexRole: 'admin' }) };
  await db.doc('adminRoleGrants/other-admin').set({ targetUid: 'other-admin', active: true,
    operationState: 'SUCCEEDED', version: 1, scopes: ['catalog'] });
  const otherRequest = request(create);
  otherRequest.auth.uid = 'other-admin';
  await assert.rejects(api.saveAdminProduct(otherRequest, { auth: otherAuth, db }),
    { code: 'already-exists' });
  await assert.rejects(api.getAdminProduct({ data: { productId: id } }, services),
    { code: 'unauthenticated' });
  assert.equal((await db.doc('catalogCounters/legacyId').get()).data().next, 103);
  assert.equal((await db.doc(`products/${id}`).get()).data().status, 'DRAFT');
  const beforeVariant = await support.getAdminProductReadiness(request({ productId: id }), services);
  assert.equal(beforeVariant.result.ready, false);
  assert.deepEqual(beforeVariant.result.checks.filter((check) => check.status === 'MISSING')
    .map((check) => check.code), ['ACTIVE_VARIANT']);
  assert.equal(JSON.stringify(beforeVariant).includes('onHand'), false);
  const audit = (await db.doc('adminAuditLogs/product-create-001').get()).data();
  assert.deepEqual(audit.result, { id, revision: 1 });
  assert.equal(JSON.stringify(audit).includes('seed.jpg'), false);
  await assert.rejects(api.publishAdminProduct(request({ productId: id,
    expectedRevision: 1, operationId: 'publish-too-early' }), services),
  { code: 'failed-precondition' });

  const variantCreate = { productId: id, operationId: 'variant-create-01', patch: {
    sku: 'NEW-BLUE-M', name: 'Blue Medium', priceMinor: 90000, mrpMinor: 120000,
    sortOrder: 1, attributes: { color: 'Blue', size: 'M' },
    approvedMediaRef: { sourceProductId: 'source-product', sourceVariantId: 'source-variant' } } };
  const variant = await api.saveAdminVariant(request(variantCreate), services);
  const variantId = variant.result.variant.id;
  assert.equal(variant.result.variant.active, false);
  assert.equal(variant.result.productRevision, 2);
  assert.deepEqual(await api.saveAdminVariant(request(variantCreate), services), variant);
  const stock = (await db.doc(`inventory/${variantId}`).get()).data();
  assert.deepEqual([stock.onHand, stock.reserved, stock.available], [0, 0, 0]);
  await assert.rejects(api.saveAdminVariant(request({ ...variantCreate,
    operationId: 'duplicate-sku-01' }), services), { code: 'already-exists' });
  assert.equal((await db.doc('adminAuditLogs/duplicate-sku-01').get()).exists, false);
  const active = await api.setAdminVariantActive(request({ productId: id, variantId,
    expectedRevision: 1, operationId: 'variant-activate1', active: true }), services);
  assert.equal(active.result.variant.revision, 2);
  assert.equal(active.result.productRevision, 3);
  const ready = await support.getAdminProductReadiness(request({ productId: id }), services);
  assert.equal(ready.result.ready, true);
  assert.equal(ready.result.revision, 3);
  await assert.rejects(api.setAdminVariantActive(request({ productId: id, variantId,
    expectedRevision: 1, operationId: 'stale-variant-01', active: false }), services),
  { code: 'aborted' });
  const published = await api.publishAdminProduct(request({ productId: id,
    expectedRevision: 3, operationId: 'product-publish1' }), services);
  assert.equal(published.result.product.status, 'ACTIVE');
  assert.equal(published.result.product.minPriceMinor, 90000);
  assert.equal(published.result.product.availability, 'OUT_OF_STOCK');
  assert.deepEqual(await api.saveAdminProduct(request(create), services), created);
  await assert.rejects(api.saveAdminProduct(request({ productId: id,
    expectedRevision: 1, operationId: 'product-stale-01',
    patch: { name: 'Stale Name' } }), services), { code: 'aborted' });
  assert.equal((await db.doc('adminAuditLogs/product-stale-01').get()).exists, false);

  const second = await api.saveAdminProduct(request({ operationId: 'second-product01',
    patch: { name: 'Second Draft' } }), services);
  assert.equal(second.result.product.legacyId, 103);
  await assert.rejects(api.saveAdminVariant(request({ productId: second.result.product.id,
    operationId: 'duplicate-sku-02', patch: { ...variantCreate.patch } }), services),
  { code: 'already-exists' });
  assert.equal((await db.doc('adminAuditLogs/duplicate-sku-02').get()).exists, false);
  const collisionId = variantIdFor('catalog-admin', 'variant-id-collide');
  const collisionKey = db.doc(keyPath('variantId', collisionId));
  await collisionKey.set({ kind: 'variantId', value: collisionId,
    targetPath: 'products/source-product/variants/other' });
  await assert.rejects(api.saveAdminVariant(request({ productId: second.result.product.id,
    operationId: 'variant-id-collide', patch: { ...variantCreate.patch, sku: 'UNIQUE-SKU' } }),
  services), { code: 'already-exists' });
  assert.equal((await db.doc(`inventory/${collisionId}`).get()).exists, false);
  await collisionKey.delete();
  const archivedDraft = await api.archiveAdminProduct(request({
    productId: second.result.product.id, expectedRevision: 1,
    operationId: 'archive-draft-01' }), services);
  assert.equal(archivedDraft.result.product.status, 'ARCHIVED');
  const concurrent = await Promise.all(['concurrent-product-a', 'concurrent-product-b']
    .map((operationId, index) => api.saveAdminProduct(request({ operationId,
      patch: { name: `Concurrent Draft ${index}` } }), services)));
  assert.deepEqual(concurrent.map((item) => item.result.product.legacyId).sort(), [104, 105]);
  assert.equal((await db.doc('catalogCounters/legacyId').get()).data().next, 106);
  await assert.rejects(categories.setAdminCategoryActive(request({ categoryId: 'new-cat',
    expectedRevision: 1, operationId: 'deactivate-cat-01', active: false }), services),
  { code: 'failed-precondition' });
  await assert.rejects(categories.setAdminBrandActive(request({ brandId: 'new-brand',
    expectedRevision: 1, operationId: 'deactivate-brand1', active: false }), services),
  { code: 'failed-precondition' });
  await assert.rejects(api.setAdminVariantActive(request({ productId: id, variantId,
    expectedRevision: 2, operationId: 'last-variant-off', active: false }), services),
  { code: 'failed-precondition' });
  assert.equal((await db.doc(`inventory/${variantId}`).get()).data().available, 0);

  const simpleRequest = { operationId: 'simple-create-001', patch: {
    name: 'Simple Test Product', productType: 'SIMPLE',
    simpleVariant: { sku: 'SIMPLE-TEST-01', priceMinor: 49900, mrpMinor: 69900 },
    categoryId: 'new-cat', brandId: 'new-brand', shortDescription: 'Simple test product',
    description: 'A simple product with trusted inventory.', shippingInformation: 'Standard delivery',
    returnPolicy: 'Seven day return', approvedMediaRef: { sourceProductId: 'source-product' },
  } };
  const simple = await api.saveAdminProduct(request(simpleRequest), services);
  const simpleId = simple.result.product.id;
  const defaultId = simple.result.product.simpleVariant.id;
  assert.equal(simple.result.product.productType, 'SIMPLE');
  assert.deepEqual(await api.saveAdminProduct(request(simpleRequest), services), simple);
  assert.equal((await db.doc(`products/${simpleId}`).collection('variants').get()).size, 1);
  const defaultVariant = await db.doc(`products/${simpleId}/variants/${defaultId}`).get();
  const defaultStock = await db.doc(`inventory/${defaultId}`).get();
  assert.equal(defaultVariant.data().active, true);
  assert.deepEqual([defaultStock.data().revision, defaultStock.data().onHand,
    defaultStock.data().reserved, defaultStock.data().available], [1, 0, 0, 0]);
  assert.equal((await support.getAdminProductReadiness(request({ productId: simpleId }), services)).result.ready, true);
  await assert.rejects(api.saveAdminVariant(request({ productId: simpleId,
    operationId: 'simple-extra-variant', patch: variantCreate.patch }), services),
  { code: 'failed-precondition' });
  await assert.rejects(api.saveAdminProduct(request({ productId: simpleId,
    expectedRevision: 1, operationId: 'simple-convert-01',
    patch: { productType: 'VARIABLE' } }), services), { code: 'failed-precondition' });
  const editedSimple = await api.saveAdminProduct(request({ productId: simpleId,
    expectedRevision: 1, operationId: 'simple-price-01', patch: {
      simpleVariant: { sku: 'SIMPLE-TEST-01', priceMinor: 45000, mrpMinor: 69900 },
    } }), services);
  assert.equal(editedSimple.result.product.minPriceMinor, 45000);
  assert.equal((await db.doc(`inventory/${defaultId}`).get()).data().revision, 1);
  const publishedSimple = await api.publishAdminProduct(request({ productId: simpleId,
    expectedRevision: 2, operationId: 'simple-publish-01' }), services);
  assert.equal(publishedSimple.result.product.status, 'ACTIVE');
  await db.doc('adminRoleGrants/catalog-admin').set(grant(true, ['catalog', 'inventory']));
  const adjustedSimple = await inventoryApi.adjustAdminStock(request({
    variantId: defaultId, expectedRevision: 1, operationId: 'simple-stock-01',
    mode: 'DELTA', deltaOnHand: 3, reasonCode: 'RECEIPT', note: 'Simple product stock test',
  }), services);
  assert.equal(adjustedSimple.result.inventory.available, 3);
  assert.equal((await db.doc(`inventory/${defaultId}`).get()).data().revision, 2);
  await db.doc('adminRoleGrants/catalog-admin').set(grant(true));
  const activeSimpleEdit = { productId: simpleId, expectedRevision: 3,
    operationId: 'simple-active-price-01', patch: {
      simpleVariant: { sku: 'SIMPLE-TEST-02', priceMinor: 42500, mrpMinor: 69900 },
    } };
  const activeEditResult = await api.saveAdminProduct(request(activeSimpleEdit), services);
  assert.deepEqual(await api.saveAdminProduct(request(activeSimpleEdit), services), activeEditResult);
  assert.equal(activeEditResult.result.product.minPriceMinor, 42500);
  assert.equal(activeEditResult.result.product.simpleVariant.sku, 'SIMPLE-TEST-02');
  assert.equal((await db.doc(`products/${simpleId}`).get()).get('minPriceMinor'), 42500);
  assert.equal((await db.doc(`products/${simpleId}/variants/${defaultId}`).get()).get('priceMinor'), 42500);
  assert.deepEqual([(await db.doc(`inventory/${defaultId}`).get()).get('revision'),
    (await db.doc(`inventory/${defaultId}`).get()).get('available')], [2, 3]);
  await assert.rejects(api.saveAdminProduct(request({ productId: id,
    expectedRevision: 4, operationId: 'variable-convert-01',
    patch: { productType: 'SIMPLE', simpleVariant: {
      sku: 'INVALID-CONVERSION', priceMinor: 100, mrpMinor: 120,
    } } }), services), { code: 'failed-precondition' });

  const products = await api.listAdminProducts(request({ limit: 1, status: 'ACTIVE' }), services);
  assert.equal(products.result.items.length, 1);
  assert.ok(products.result.nextCursor);
  assert.equal((await api.listAdminProducts(request({ limit: 1, status: 'ACTIVE',
    cursor: products.result.nextCursor }), services)).result.items.length, 1);
  assert.equal((await api.listAdminProducts(request({ searchPrefix: 'new', order: 'nameAsc' }),
    services)).result.items[0].id, id);
  assert.ok((await api.listAdminProducts(request({ status: 'ACTIVE', categoryId: 'new-cat',
    limit: 5 }), services)).result.items.some((item) => item.id === id));
  assert.equal((await api.getAdminProduct(request({ productId: id }), services)).result.product.id, id);
  const listedVariants = await api.listAdminVariants(request({ productId: id }), services);
  assert.equal(listedVariants.result.items.length, 1);
  assert.equal(listedVariants.result.items[0].image.altText, 'Source product');
  const operation = await support.reconcileAdminCatalogOperation(request({
    operationId: 'archive-draft-01',
  }), services);
  assert.deepEqual(operation.result, { state: 'COMMITTED', targetType: 'product',
    action: 'ARCHIVE', targetId: second.result.product.id });
  assert.equal((await api.getAdminVariant(request({ productId: id, variantId }), services)).result.variant.id,
    variantId);

  await db.doc('banners/product-banner').set({ active: true, actionType: 'PRODUCT', actionValue: id });
  await assert.rejects(api.archiveAdminProduct(request({ productId: id,
    expectedRevision: 4, operationId: 'archive-blocked-1' }), services),
  { code: 'failed-precondition' });
  await db.doc('banners/product-banner').delete();
  const archived = await api.archiveAdminProduct(request({ productId: id,
    expectedRevision: 4, operationId: 'archive-product1' }), services);
  assert.equal(archived.result.product.status, 'ARCHIVED');
  await assert.rejects(api.publishAdminProduct(request({ productId: id,
    expectedRevision: 5, operationId: 'republish-denied' }), services),
  { code: 'failed-precondition' });
  await assert.rejects(api.saveAdminVariant(request({ productId: id, variantId,
    expectedRevision: 2, operationId: 'edit-archived-01', patch: { name: 'Changed' } }), services),
  { code: 'failed-precondition' });
  assert.equal((await db.doc(`inventory/${variantId}`).get()).data().available, 0);

  await db.doc('adminRoleGrants/catalog-admin').set(grant(true, ['catalog'], 2));
  await assert.rejects(api.saveAdminProduct(request(create), services),
    { code: 'already-exists' });
  await assert.rejects(support.reconcileAdminCatalogOperation(request({
    operationId: 'archive-draft-01',
  }), services), { code: 'permission-denied' });

  await db.doc('adminRoleGrants/catalog-admin').set(grant(false));
  await assert.rejects(support.reconcileAdminCatalogOperation(request({
    operationId: 'archive-draft-01',
  }), services), { code: 'permission-denied' });
  await assert.rejects(api.getAdminProduct(request({ productId: id }), services),
    { code: 'permission-denied' });
  await db.doc('adminRoleGrants/catalog-admin').set(grant(true, ['orders']));
  await assert.rejects(api.listAdminProducts(request({}), services),
    { code: 'permission-denied' });
  console.log('C4.2.2 product and variant emulator integration passed.');
}

if (require.main === module) main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
