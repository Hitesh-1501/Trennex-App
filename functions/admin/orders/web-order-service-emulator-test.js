'use strict';

// Test-only fixture and orchestration. Invoked only by the guarded demo runner.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { initializeEmptyLedgers } = require('../dashboard/order-metrics/metric-initialization');
const { codeHash } = require('../marketing/coupon-repository');

function loopback(host) {
  return /^(127\.0\.0\.1|localhost):[0-9]{2,5}$/.test(host || '');
}
function verifyEnvironment() {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  assert.ok(loopback(process.env.FIRESTORE_EMULATOR_HOST));
  assert.ok(loopback(process.env.FIREBASE_AUTH_EMULATOR_HOST));
  assert.ok(!process.env.GOOGLE_APPLICATION_CREDENTIALS);
  assert.ok(!process.env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE);
  const web = path.resolve(__dirname, '..', '..', '..', '..', '..', 'web projects', 'TrenNex-Admin');
  assert.ok(existsSync(path.join(web, 'src', 'features', 'orders', 'tests', 'orders-web-emulator.test.ts')));
  return web;
}
async function main() {
  const web = verifyEnvironment();
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const auth = getAuth();
  await initializeEmptyLedgers(db);
  await require('../checkout-admission-test-helper').openDemoAdmission(db);
  const prefix = randomUUID().replaceAll('-', '').slice(0, 12);
  const password = 'synthetic-test-password-123';
  async function user(role) {
    const email = `c73-${role}-${prefix}@example.test`;
    const created = await auth.createUser({ email, password });
    if (role === 'admin') {
      await auth.setCustomUserClaims(created.uid, { trennexRole: 'admin' });
      await db.doc(`adminRoleGrants/${created.uid}`).set({ targetUid: created.uid,
        active: true, operationState: 'SUCCEEDED', version: 1, scopes: ['orders'] });
    }
    const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
      + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-trennex', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.ok(response.ok);
    return { uid: created.uid, email, token: (await response.json()).idToken };
  }
  const admin = await user('admin');
  const customer = await user('customer');
  async function call(name, token, data) {
    const response = await fetch(`http://127.0.0.1:5001/demo-trennex/asia-south1/${name}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ data }),
    });
    return response.json();
  }
  const product = db.doc(`products/prd_${prefix}`);
  const variant = product.collection('variants').doc(`var_${prefix}`);
  await product.set({ status: 'ACTIVE', legacyId: Date.now(), name: 'Synthetic Product',
    thumbnail: { url: 'https://example.test/synthetic.png' } });
  await variant.set({ productId: product.id, active: true, sku: `SKU-${prefix}`, name: 'Standard',
    priceMinor: 1000, mrpMinor: 1200, attributes: {} });
  const inventory = db.doc(`inventory/${variant.id}`);
  await inventory.set({ productId: product.id, variantId: variant.id, onHand: 10,
    available: 10, reserved: 0, lowStockThreshold: 1, revision: 1 });
  const couponId = `cpn_${prefix}`;
  const couponCode = `C7WEB${prefix.toUpperCase()}`;
  await db.doc(`couponCodes/${codeHash(couponCode)}`).set({ couponId });
  const coupon = db.doc(`coupons/${couponId}`);
  await coupon.set({ schemaVersion: 2, codeHash: codeHash(couponCode),
    codeLast4: couponCode.slice(-4), label: 'Synthetic coupon', status: 'ACTIVE',
    active: true, target: { type: 'PRODUCT', ids: [product.id] },
    discount: { type: 'PERCENT_BPS', valueMinorOrBps: 2000 },
    minEligibleMinor: 0, maxDiscountMinor: null, globalLimit: 1,
    perUserLimit: 1, redeemedCount: 0, startAt: null, endAt: null, revision: 1 });
  async function checkout(suffix, schemaVersion) {
    const requestId = `checkout-${prefix}-${suffix}`;
    await db.doc(`users/${customer.uid}/orderRequests/${requestId}`).set({
      schemaVersion, status: 'PENDING', items: [{ productId: product.id, variantId: variant.id, quantity: 1 }],
      itemCount: 1, shippingAddress: { address: 'Synthetic street' },
      recipient: { name: 'Synthetic customer' }, payment: { method: 'COD' },
      ...(schemaVersion === 2 ? { acceptedTotalMinor: 800, couponCode } : {}),
      createdAt: Timestamp.now(),
    });
    const response = await call('createOrder', customer.token, { requestId });
    assert.ok(response.result?.orderId, JSON.stringify(response));
    return response.result.orderId;
  }
  const v1 = await checkout('v1a', 1);
  const v1Other = await checkout('v1b', 1);
  const v2 = await checkout('v2', 2);
  const orderRefs = [v1, v1Other, v2].map((id) => db.doc(`orders/${id}`));
  const before = await Promise.all(orderRefs.map(async (ref) => ({
    order: (await ref.get()).data(),
    item: (await ref.collection('items').doc('1').get()).data(),
  })));
  const stockBefore = (await inventory.get()).data();
  const couponBefore = (await coupon.get()).data();
  const webEnv = { ...process.env, CI: 'true', TRENNEX_WEB_EMULATOR_TEST: '1',
    TRENNEX_TEST_ADMIN_EMAIL: admin.email, TRENNEX_TEST_CUSTOMER_EMAIL: customer.email,
    TRENNEX_TEST_PASSWORD: password, TRENNEX_TEST_V1: v1,
    TRENNEX_TEST_V1_OTHER: v1Other, TRENNEX_TEST_V2: v2 };
  function webRun(mode) {
    const result = spawnSync(process.execPath, [path.join(web, 'node_modules', 'vitest', 'vitest.mjs'),
      'run', 'src/features/orders/tests/orders-web-emulator.test.ts', '--no-file-parallelism',
      '--reporter=dot', '--testTimeout=240000'], { cwd: web, env: { ...webEnv, TRENNEX_TEST_MODE: mode },
      encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    process.stdout.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    assert.equal(result.status, 0, `Web SDK integration ${mode} failed`);
  }
  webRun('authorized');
  for (let index = 0; index < orderRefs.length; index += 1) {
    const ref = orderRefs[index];
    const after = (await ref.get()).data();
    assert.equal(after.totalMinor, before[index].order.totalMinor);
    assert.deepEqual((await ref.collection('items').doc('1').get()).data(), before[index].item);
  }
  const stockAfter = (await inventory.get()).data();
  assert.equal(stockAfter.onHand, stockBefore.onHand + 1);
  assert.equal(stockAfter.available, stockBefore.available + 1);
  assert.equal(stockAfter.revision, stockBefore.revision + 1);
  assert.deepEqual((await coupon.get()).data(), couponBefore);
  await db.doc(`adminRoleGrants/${admin.uid}`).update({ scopes: ['catalog'] });
  webRun('revoked');
  console.log('C7.3 Web SDK Orders service against guarded demo emulators: passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
