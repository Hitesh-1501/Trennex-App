'use strict';

process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');

async function main() {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore(); const auth = getAuth();
  const prefix = randomUUID().replaceAll('-', '').slice(0, 12);
  async function identity(role) {
    const email = `c722-${role}-${prefix}@example.test`;
    const user = await auth.createUser({ email, password: 'test-password-123' });
    if (role === 'admin') await auth.setCustomUserClaims(user.uid, { trennexRole: 'admin' });
    if (role === 'admin') await db.doc(`adminRoleGrants/${user.uid}`).set({
      targetUid: user.uid, active: true, operationState: 'SUCCEEDED',
      version: 1, scopes: ['orders'] });
    const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
      + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-trennex', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'test-password-123', returnSecureToken: true }),
    });
    assert.ok(response.ok);
    return { user, token: (await response.json()).idToken };
  }
  const admin = await identity('admin');
  const customer = await identity('customer');
  const host = process.env.TRENNEX_FUNCTIONS_EMULATOR_HOST || '127.0.0.1:5001';
  async function call(name, token, data) {
    const response = await fetch(`http://${host}/demo-trennex/asia-south1/${name}`, {
      method: 'POST', headers: { 'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ data }),
    });
    return response.json();
  }
  const product = db.doc(`products/prd_${prefix}`);
  const variant = product.collection('variants').doc(`var_${prefix}`);
  await product.set({ status: 'ACTIVE', legacyId: Date.now(), name: 'Test Product',
    thumbnail: { url: 'https://example.test/product.png' } });
  await variant.set({ active: true, sku: `SKU-${prefix}`, name: 'Standard',
    priceMinor: 1000, mrpMinor: 1200, attributes: {} });
  const inventory = db.doc(`inventory/${variant.id}`);
  await inventory.set({ productId: product.id, variantId: variant.id,
    onHand: 5, available: 5, reserved: 0, lowStockThreshold: 1, revision: 1 });
  const requestId = `checkout-${prefix}`;
  const checkoutRef = db.doc(`users/${customer.user.uid}/orderRequests/${requestId}`);
  await checkoutRef.set({ schemaVersion: 1, status: 'PENDING',
    items: [{ productId: product.id, variantId: variant.id, quantity: 1 }],
    itemCount: 1, shippingAddress: { address: 'Private street' },
    recipient: { name: 'Private customer' }, payment: { method: 'COD' },
    createdAt: Timestamp.now() });
  const checkout = await call('createOrder', customer.token, { requestId });
  assert.ok(checkout.result?.orderId, JSON.stringify(checkout));
  const orderId = checkout.result.orderId;
  const orderRef = db.doc(`orders/${orderId}`);
  const before = (await orderRef.get()).data();
  const stockBefore = (await inventory.get()).data();
  const lineBefore = (await orderRef.collection('items').doc('1').get()).data();
  const operationId = `order-operation-${prefix}`;
  const payload = { orderId, action: 'MARK_PACKED', expectedRevision: 0, operationId };
  assert.equal((await call('getAdminOrder', customer.token, { orderId })).error?.status,
    'PERMISSION_DENIED');
  const initial = await call('getAdminOrder', admin.token, { orderId });
  assert.deepEqual(initial.result?.result?.allowedActions, ['MARK_PACKED'], JSON.stringify(initial));
  const dashboardBefore = await call('getAdminDashboard', admin.token, { days: 7 });
  assert.equal(dashboardBefore.result?.schemaVersion, 2, JSON.stringify(dashboardBefore));
  const placementBefore = dashboardBefore.result.sections.orders;
  const transition = await call('transitionAdminOrder', admin.token, payload);
  assert.equal(transition.result?.result?.status, 'PACKED', JSON.stringify(transition));
  const dashboardAfter = await call('getAdminDashboard', admin.token, { days: 7 });
  assert.equal(dashboardAfter.result?.schemaVersion, 2, JSON.stringify(dashboardAfter));
  const placementAfter = dashboardAfter.result.sections.orders;
  assert.equal(placementAfter.totalPlacedOrders, placementBefore.totalPlacedOrders);
  assert.equal(placementAfter.nonCancelledOrders, placementBefore.nonCancelledOrders);
  assert.deepEqual(placementAfter.activity, placementBefore.activity);
  assert.deepEqual(placementAfter.placedOrderValue, placementBefore.placedOrderValue);
  const replay = await call('transitionAdminOrder', admin.token, payload);
  assert.deepEqual(replay.result, transition.result);
  const recovered = await call('reconcileAdminOrderOperation', admin.token, { operationId });
  assert.equal(recovered.result?.result?.state, 'COMMITTED');
  assert.deepEqual(recovered.result.result.result, transition.result.result);
  const list = await call('listAdminOrders', admin.token, { status: 'PACKED' });
  assert.ok(list.result?.result?.items.some((item) => item.id === orderId));
  const detail = await call('getAdminOrder', admin.token, { orderId });
  assert.equal(detail.result?.result?.order?.revision, 1);
  assert.deepEqual(detail.result?.result?.allowedActions, []);
  const timeline = await call('listAdminOrderEvents', admin.token, { orderId });
  assert.equal(timeline.result?.result?.events?.length, 1);
  assert.equal(JSON.stringify(timeline).includes(admin.user.uid), false);
  const after = (await orderRef.get()).data();
  assert.equal(after.totalMinor, before.totalMinor);
  assert.deepEqual((await orderRef.collection('items').doc('1').get()).data(), lineBefore);
  assert.deepEqual((await inventory.get()).data(), stockBefore);
  const checkoutReplay = await call('createOrder', customer.token, { requestId });
  assert.equal(checkoutReplay.result?.orderId, orderId);
  await db.doc(`adminRoleGrants/${admin.user.uid}`).update({ scopes: ['catalog'] });
  assert.equal((await call('reconcileAdminOrderOperation', admin.token,
    { operationId })).error?.status, 'PERMISSION_DENIED');
  await db.doc(`adminRoleGrants/${admin.user.uid}`).update({ scopes: ['orders'] });
  await auth.updateUser(admin.user.uid, { disabled: true });
  assert.equal((await call('reconcileAdminOrderOperation', admin.token,
    { operationId })).error?.status, 'UNAUTHENTICATED');
  await auth.updateUser(admin.user.uid, { disabled: false });
  await auth.revokeRefreshTokens(admin.user.uid);
  const revoked = await call('reconcileAdminOrderOperation', admin.token, { operationId });
  assert.equal(revoked.error?.status, 'UNAUTHENTICATED', JSON.stringify(revoked));
  console.log('C7.2.2 five-callable Auth/Firestore/Functions emulator: passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
