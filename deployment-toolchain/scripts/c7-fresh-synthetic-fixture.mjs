import assert from 'node:assert/strict';

export function assertDemoFixtureTarget(env = process.env) {
  if (env.GCLOUD_PROJECT !== 'demo-trennex'
      || env.FIREBASE_PROJECT_ID !== 'demo-trennex'
      || !/^127\.0\.0\.1:\d+$/.test(env.FIRESTORE_EMULATOR_HOST || '')
      || !/^127\.0\.0\.1:\d+$/.test(env.FIREBASE_AUTH_EMULATOR_HOST || '')
      || env.GOOGLE_APPLICATION_CREDENTIALS)
    throw Error('C7_SYNTHETIC_FIXTURE_DEMO_ONLY');
}

async function ensureUser(auth, uid, email, admin = false) {
  let user;
  try { user = await auth.getUser(uid); }
  catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    user = await auth.createUser({ uid, email, password: 'demo-only-password-123' });
    if (admin) {
      await auth.setCustomUserClaims(uid, { trennexRole: 'admin' });
      user = await auth.getUser(uid);
    }
  }
  assert.equal(user.email, email);
  assert.equal(user.disabled, false);
  if (admin) assert.equal(user.customClaims?.trennexRole, 'admin');
  else assert.equal(user.customClaims?.trennexRole, undefined);
  return user;
}

async function ensureDoc(db, path, value) {
  const ref = db.doc(path);
  const existing = await ref.get();
  if (existing.exists) assert.deepEqual(existing.data(), value, `Fixture drift: ${path}`);
  else await ref.create(value);
}

/** Seed only bounded synthetic catalog entities. Order and review history must
 * be produced by callables, never inserted by this fixture. */
export async function seedDemoCatalog(db, auth) {
  assertDemoFixtureTarget();
  const admin = await ensureUser(auth, 'c7fresh_admin_001',
    'c7fresh-admin@example.test', true);
  const customer = await ensureUser(auth, 'c7fresh_customer_001',
    'c7fresh-customer@example.test');
  await ensureUser(auth, 'c7fresh_customer_002', 'c7fresh-customer2@example.test');
  await ensureDoc(db, `adminRoleGrants/${admin.uid}`, { targetUid: admin.uid,
    active: true, operationState: 'SUCCEEDED', version: 1,
    scopes: ['catalog', 'inventory', 'orders', 'reviews', 'promotions', 'media', 'audit'] });
  await ensureDoc(db, 'categories/c7fresh_category', { schemaVersion: 1,
    name: 'Synthetic category', slug: 'c7fresh-category', active: true });
  await ensureDoc(db, 'brands/c7fresh_brand', { schemaVersion: 1,
    name: 'Synthetic brand', slug: 'c7fresh-brand', active: true });
  const productId = 'prd_c7fresh_available';
  const variantId = 'var_c7fresh_available';
  await ensureDoc(db, `products/${productId}`, { status: 'ACTIVE',
    name: 'Synthetic C7 product', categoryId: 'c7fresh_category',
    brandId: 'c7fresh_brand', legacyId: 700001, returnPolicy: '7-day return',
    thumbnail: { url: 'https://example.test/c7-fresh-product.png' } });
  await ensureDoc(db, `products/${productId}/variants/${variantId}`, {
    productId, active: true, sku: 'C7-FRESH-AVAILABLE', name: 'Standard',
    priceMinor: 1000, mrpMinor: 1200, attributes: {} });
  await ensureDoc(db, `inventory/${variantId}`, { productId, variantId,
    onHand: 5, available: 5, reserved: 0, lowStockThreshold: 1, revision: 1 });
  await ensureDoc(db, 'products/prd_c7fresh_unavailable', { status: 'ACTIVE',
    name: 'Synthetic unavailable product', legacyId: 700002,
    verifiedReviewRatingInitialized: true,
    verifiedReviewRating: { schemaVersion: 1, sum: 0, count: 0, average: 0 } });
  await ensureDoc(db, 'products/prd_c7fresh_unavailable/variants/var_c7fresh_unavailable', {
    productId: 'prd_c7fresh_unavailable', active: true,
    sku: 'C7-FRESH-UNAVAILABLE', priceMinor: 1000, mrpMinor: 1200 });
  await ensureDoc(db, 'inventory/var_c7fresh_unavailable', {
    productId: 'prd_c7fresh_unavailable', variantId: 'var_c7fresh_unavailable',
    onHand: 0, available: 0, reserved: 0, lowStockThreshold: 1, revision: 1 });
  return { admin, customer, productId, variantId };
}
