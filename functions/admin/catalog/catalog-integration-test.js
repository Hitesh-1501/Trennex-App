'use strict';

const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const api = require('./catalog-callables');
const { inventory, backfill } = require('./catalog-migration');
const { keyPath } = require('./catalog-keys');

async function main() {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required.');
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const claims = { uid: 'catalog-admin', trennexRole: 'admin' };
  const auth = {
    verifyIdToken: async () => claims,
    getUser: async () => ({ disabled: false, customClaims: { trennexRole: 'admin' } }),
  };
  const request = (data, uid = 'catalog-admin') => ({ data,
    auth: { uid, token: { trennexRole: 'admin' } },
    rawRequest: { headers: { authorization: 'Bearer test-token' } } });
  const services = { auth, db };
  const grant = (uid, active = true) => ({ targetUid: uid, active,
    operationState: 'SUCCEEDED', version: 1, scopes: ['catalog'] });
  await db.doc('adminRoleGrants/catalog-admin').set(grant('catalog-admin'));
  await db.doc('categories/seed-root').set({ schemaVersion: 1, slug: 'seed-root',
    name: 'Seed Root', active: true, sortOrder: 1, parentId: null,
    path: ['seed-root'], level: 0,
    icon: { storagePath: 'catalog/categories/seed-root.png',
      url: 'https://example.test/icon.png', altText: 'Seed icon' } });
  await db.doc('brands/seed-brand').set({ schemaVersion: 1, slug: 'seed-brand',
    name: 'Seed Brand', active: true, sortOrder: 1 });
  await db.doc('products/seed-product').set({ schemaVersion: 1, slug: 'seed-product',
    legacyId: 101, name: 'Seed Product', normalizedName: 'seed product',
    status: 'ACTIVE', categoryId: 'seed-root',
    brandId: 'seed-brand' });
  await db.doc('products/seed-product/variants/seed-variant').set({ sku: 'SEED-SKU',
    productId: 'seed-product', active: true, name: 'Variant', priceMinor: 100, mrpMinor: 120 });
  await db.doc('inventory/seed-variant').set({ productId: 'seed-product',
    variantId: 'seed-variant', onHand: 1, reserved: 0, available: 1 });

  await db.doc('brands/duplicate-brand').set({ slug: 'seed-brand', name: 'Seed Brand',
    active: false, sortOrder: 8 });
  const duplicate = await inventory(db);
  assert.ok(duplicate.report.issues.some((issue) => issue.includes('Duplicate brandSlug')));
  await assert.rejects(backfill(db, duplicate.records, duplicate.report),
    { code: 'failed-precondition' });
  await db.doc('brands/duplicate-brand').delete();
  const collisionRef = db.doc(keyPath('brandSlug', 'seed-brand'));
  await collisionRef.set({ kind: 'brandSlug', value: 'seed-brand', targetPath: 'brands/other' });
  const collision = await inventory(db);
  assert.ok(collision.report.reservationConflicts.includes(collisionRef.path));
  await assert.rejects(backfill(db, collision.records, collision.report),
    { code: 'failed-precondition' });
  await collisionRef.delete();

  const first = await inventory(db);
  assert.deepEqual(first.report.counts, { categories: 1, brands: 1, products: 1, variants: 1 });
  assert.equal(first.report.missingRevisions.length, 4);
  assert.deepEqual(first.report.issues, []);
  await assert.rejects(api.listAdminCategories(request({ limit: 1 }), services),
    { code: 'failed-precondition' });
  await backfill(db, first.records, first.report);
  const second = await inventory(db);
  assert.equal(second.report.missingRevisions.length, 0);
  assert.deepEqual(second.report.reservationConflicts, []);
  await backfill(db, second.records, second.report);

  const createCategory = { operationId: 'create-category-01', patch: {
    name: 'New Category', sortOrder: 2, iconSourceCategoryId: 'seed-root' } };
  const created = await api.saveAdminCategory(request(createCategory), services);
  assert.equal(created.result.category.id, 'new-category');
  assert.equal(created.result.category.active, false);
  assert.equal(created.result.category.revision, 1);
  assert.deepEqual(await api.saveAdminCategory(request(createCategory), services), created);
  assert.equal((await db.collection('adminAuditLogs').get()).size, 1);
  const audit = (await db.doc('adminAuditLogs/create-category-01').get()).data();
  assert.deepEqual(audit.result, { id: 'new-category', revision: 1 });
  assert.equal(JSON.stringify(audit).includes('https://example.test/icon.png'), false);
  assert.equal((await db.doc('catalogOperationResults/create-category-01').get()).exists, true);
  await assert.rejects(api.saveAdminCategory(request({ ...createCategory,
    operationId: 'create-category-02' }), services), { code: 'already-exists' });
  assert.equal((await db.doc('adminAuditLogs/create-category-02').get()).exists, false);
  const concurrent = await Promise.allSettled(['concurrent-a1', 'concurrent-b1'].map((operationId) =>
    api.saveAdminBrand(request({ operationId, patch: {
      name: 'Concurrent Brand', sortOrder: 4 } }), services)));
  assert.equal(concurrent.filter((outcome) => outcome.status === 'fulfilled').length, 1);
  assert.equal(concurrent.filter((outcome) => outcome.status === 'rejected'
    && outcome.reason.code === 'already-exists').length, 1);
  assert.equal((await db.collection('brands').where('name', '==', 'Concurrent Brand').get()).size, 1);
  await assert.rejects(api.saveAdminCategory(request({ operationId: 'missing-parent-01',
    patch: { name: 'Orphan Category', sortOrder: 1, parentId: 'absent' } }), services),
  { code: 'failed-precondition' });
  assert.equal((await db.doc('categories/orphan-category').get()).exists, false);
  assert.equal((await db.doc('adminAuditLogs/missing-parent-01').get()).exists, false);
  await assert.rejects(api.saveAdminCategory(request({ operationId: 'self-parent-0001',
    patch: { name: 'Self Parent', sortOrder: 1, parentId: 'self-parent' } }), services),
  { code: 'failed-precondition' });
  await db.doc('adminRoleGrants/other-admin').set(grant('other-admin'));
  const otherAuth = { ...auth, verifyIdToken: async () => ({ uid: 'other-admin', trennexRole: 'admin' }) };
  await assert.rejects(api.saveAdminCategory(request(createCategory, 'other-admin'),
    { auth: otherAuth, db }), { code: 'already-exists' });

  const page1 = await api.listAdminCategories(request({ limit: 1 }), services);
  assert.equal(page1.result.items.length, 1);
  assert.ok(page1.result.nextCursor);
  const listedRoots = await api.listAdminCategories(request({ limit: 2, parentId: null }), services);
  const seededRoot = listedRoots.result.items.find((item) => item.id === 'seed-root');
  assert.equal(seededRoot.description, '');
  assert.deepEqual(seededRoot.icon, { storagePath: 'catalog/categories/seed-root.png',
    url: 'https://example.test/icon.png', altText: 'Seed icon' });
  const page2 = await api.listAdminCategories(request({ limit: 1,
    cursor: page1.result.nextCursor }), services);
  assert.notEqual(page1.result.items[0].id, page2.result.items[0].id);
  const altered = JSON.parse(Buffer.from(page1.result.nextCursor, 'base64url').toString('utf8'));
  altered.sortOrder += 1;
  await assert.rejects(api.listAdminCategories(request({ limit: 1,
    cursor: Buffer.from(JSON.stringify(altered)).toString('base64url') }), services),
  { code: 'invalid-argument' });
  await assert.rejects(api.listAdminCategories(request({ limit: 1,
    cursor: page1.result.nextCursor }, 'other-admin'), { auth: otherAuth, db }),
  { code: 'invalid-argument' });
  await assert.rejects(api.listAdminCategories(request({ limit: 1, active: true,
    cursor: page1.result.nextCursor }), services), { code: 'invalid-argument' });

  const child = await api.saveAdminCategory(request({ operationId: 'create-child-0001',
    patch: { name: 'Child Category', sortOrder: 1, parentId: 'seed-root' } }), services);
  assert.deepEqual(child.result.category.path, ['seed-root', 'child-category']);
  await assert.rejects(api.saveAdminCategory(request({ categoryId: 'seed-root',
    expectedRevision: 1, operationId: 'cycle-parent-01',
    patch: { parentId: 'child-category' } }), services), { code: 'failed-precondition' });
  await assert.rejects(api.setAdminCategoryActive(request({ categoryId: 'child-category',
    expectedRevision: 1, operationId: 'activate-child-01', active: true }), services),
  { code: 'failed-precondition' });
  await assert.rejects(api.setAdminCategoryActive(request({ categoryId: 'seed-root',
    expectedRevision: 1, operationId: 'deactivate-root1', active: false }), services),
  { code: 'failed-precondition' });
  await db.doc('categories/legacy-descendant').set({ schemaVersion: 1, revision: 1,
    slug: 'legacy-descendant', name: 'Legacy Descendant', active: true,
    sortOrder: 3, parentId: 'child-category', path: ['seed-root', 'child-category', 'legacy-descendant'], level: 2 });
  await db.doc('products/seed-product').update({ status: 'DRAFT' });
  await db.doc('categories/child-category').update({ active: false });
  await assert.rejects(api.setAdminCategoryActive(request({ categoryId: 'seed-root',
    expectedRevision: 1, operationId: 'deactivate-root2', active: false }), services),
  { code: 'failed-precondition' });
  await db.doc('products/seed-product').update({ status: 'ACTIVE' });

  // Category paths include their own ID. An archived product and the root itself
  // must not prevent deactivation, while the earlier active-child case still does.
  await db.doc('categories/cleanup-root').set({ schemaVersion: 1, slug: 'cleanup-root',
    name: 'Cleanup Root', active: true, sortOrder: 9, revision: 1,
    parentId: null, path: ['cleanup-root'], level: 0 });
  await db.doc('products/archived-cleanup').set({ schemaVersion: 1,
    name: 'Archived Cleanup', status: 'ARCHIVED', categoryId: 'cleanup-root' });
  const cleanupRequest = { categoryId: 'cleanup-root', expectedRevision: 1,
    operationId: 'deactivate-cleanup-root', active: false };
  const cleanup = await api.setAdminCategoryActive(request(cleanupRequest), services);
  assert.equal(cleanup.result.category.active, false);
  assert.equal(cleanup.result.category.revision, 2);
  assert.deepEqual(await api.setAdminCategoryActive(request(cleanupRequest), services), cleanup);
  assert.equal((await db.doc('adminAuditLogs/deactivate-cleanup-root').get()).exists, true);
  assert.equal((await db.doc('catalogOperationResults/deactivate-cleanup-root').get()).exists, true);
  assert.equal((await db.doc('products/archived-cleanup').get()).data().status, 'ARCHIVED');

  const brand = await api.saveAdminBrand(request({ operationId: 'create-brand-001',
    patch: { name: 'Second Brand', sortOrder: 2 } }), services);
  assert.equal(brand.result.brand.active, false);
  const brands = await api.listAdminBrands(request({ limit: 2 }), services);
  assert.ok(brands.result.items.every((item) => item.description === ''));
  await assert.rejects(api.setAdminBrandActive(request({ brandId: 'seed-brand',
    expectedRevision: 1, operationId: 'deactivate-brand', active: false }), services),
  { code: 'failed-precondition' });
  const activeBrand = await api.setAdminBrandActive(request({ brandId: 'second-brand',
    expectedRevision: 1, operationId: 'activate-brand01', active: true }), services);
  assert.equal(activeBrand.result.brand.revision, 2);
  await assert.rejects(api.saveAdminBrand(request({ brandId: 'second-brand',
    expectedRevision: 1, operationId: 'edit-stale-brand', patch: { name: 'Changed' } }), services),
  { code: 'aborted' });
  assert.equal((await db.doc('adminAuditLogs/edit-stale-brand').get()).exists, false);

  claims.uid = 'catalog-admin';
  await db.doc('adminRoleGrants/catalog-admin').set(grant('catalog-admin', false));
  await assert.rejects(api.listAdminBrands(request({ limit: 2 }), services),
    { code: 'permission-denied' });
  await db.doc('adminRoleGrants/catalog-admin').set({ ...grant('catalog-admin'), scopes: ['orders'] });
  await assert.rejects(api.saveAdminBrand(request({ operationId: 'wrong-scope-01',
    patch: { name: 'Denied Brand', sortOrder: 1 } }), services),
  { code: 'permission-denied' });
  console.log('C4.2.1 catalog emulator integration passed.');
}

if (require.main === module) main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
