'use strict';

process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { initializeEmptyLedgers } = require('../dashboard/order-metrics/metric-initialization');
const { finishScan } = require('../dashboard/order-metrics/metric-initialization');
const { processOne, advanceLane } = require('../dashboard/order-metrics/metric-processor');
const { certify } = require('../dashboard/order-metrics/metric-certification');
const { codeHash } = require('../marketing/coupon-repository');
const { movementId } = require('../inventory/inventory-checkout');

async function main() {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore(); const auth = getAuth();
  await initializeEmptyLedgers(db);
  await require('../checkout-admission-test-helper').openDemoAdmission(db);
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
  const admissionRef = db.doc('checkoutAdmission/staging');
  await admissionRef.update({ state: 'CLOSED', revision: 2 });
  const blocked = await call('createOrder', customer.token, { requestId });
  assert.equal(blocked.error?.status, 'UNAVAILABLE');
  assert.equal((await checkoutRef.get()).get('status'), 'PENDING');
  assert.equal((await inventory.get()).get('available'), 5);
  await admissionRef.update({ state: 'OPEN', revision: 3 });
  const checkout = await call('createOrder', customer.token, { requestId });
  assert.ok(checkout.result?.orderId, JSON.stringify(checkout));
  const orderId = checkout.result.orderId;
  const contribution = await db.doc(`orderMetricContributions/${orderId}`).get();
  assert.equal(contribution.exists, true);
  assert.equal(contribution.get('totalMinor'), 1000);
  assert.equal((await finishScan(db, undefined, true)).state, 'ACTIVE');
  assert.equal(await processOne(db, 'g1', orderId), 'APPLIED');
  await advanceLane(db, 'g1', contribution.get('lane'));
  assert.equal((await certify(db)).state, 'VERIFIED_COMPLETE');
  const orderRef = db.doc(`orders/${orderId}`);
  const before = (await orderRef.get()).data();
  const stockBefore = (await inventory.get()).data();
  const lineBefore = (await orderRef.collection('items').doc('1').get()).data();
  const operationId = `order-operation-${prefix}`;
  const payload = { orderId, action: 'MARK_PACKED', expectedRevision: 0, operationId };
  assert.equal((await call('getAdminOrder', customer.token, { orderId })).error?.status,
    'PERMISSION_DENIED');
  const initial = await call('getAdminOrder', admin.token, { orderId });
  assert.deepEqual(initial.result?.result?.allowedActions, ['MARK_PACKED', 'CANCEL_ORDER'], JSON.stringify(initial));
  const dashboardBefore = await call('getAdminDashboard', admin.token, { days: 7 });
  assert.equal(dashboardBefore.result?.schemaVersion, 3, JSON.stringify(dashboardBefore));
  const placementBefore = dashboardBefore.result.sections.orders;
  assert.equal(placementBefore.integrityState, 'VERIFIED_COMPLETE');
  assert.equal(placementBefore.totalPlacedOrders, 1);
  assert.equal(placementBefore.placedOrderValue.minor, 1000);
  const transition = await call('transitionAdminOrder', admin.token, payload);
  assert.equal(transition.result?.result?.status, 'PACKED', JSON.stringify(transition));
  const dashboardAfter = await call('getAdminDashboard', admin.token, { days: 7 });
  assert.equal(dashboardAfter.result?.schemaVersion, 3, JSON.stringify(dashboardAfter));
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
  assert.deepEqual(detail.result?.result?.allowedActions, ['MARK_SHIPPED', 'CANCEL_ORDER']);
  const timeline = await call('listAdminOrderEvents', admin.token, { orderId });
  assert.equal(timeline.result?.result?.events?.length, 1);
  assert.equal(JSON.stringify(timeline).includes(admin.user.uid), false);
  const after = (await orderRef.get()).data();
  assert.equal(after.totalMinor, before.totalMinor);
  assert.deepEqual((await orderRef.collection('items').doc('1').get()).data(), lineBefore);
  assert.deepEqual((await inventory.get()).data(), stockBefore);
  await admissionRef.update({ state: 'CLOSED', revision: 4 });
  const checkoutReplay = await call('createOrder', customer.token, { requestId });
  assert.equal(checkoutReplay.result?.orderId, orderId);
  await admissionRef.update({ state: 'OPEN', revision: 5 });
  assert.equal((await db.doc(`orderMetricContributions/${orderId}`).get()).get('digest'),
    contribution.get('digest'));
  // The second checkout uses schema v2. A valid coupon replaces the automatic
  // promotion, and all five administrator callables run against that same order.
  const campaignId = `cmp_${prefix}`;
  const couponId = `cpn_${prefix}`;
  const couponCode = `C7TEST${prefix.toUpperCase()}`;
  await db.doc(`marketingCampaigns/${campaignId}`).set({ schemaVersion: 2,
    label: 'Automatic offer', kind: 'STANDARD', status: 'PUBLISHED', active: true,
    target: { type: 'PRODUCT', ids: [product.id] }, priority: 10,
    discount: { type: 'PERCENT_BPS', valueMinorOrBps: 1000 },
    minEligibleMinor: 0, maxDiscountMinor: null, startAt: null, endAt: null,
    revision: 1 });
  await db.doc(`couponCodes/${codeHash(couponCode)}`).set({ couponId });
  const couponRef = db.doc(`coupons/${couponId}`);
  await couponRef.set({ schemaVersion: 2, codeHash: codeHash(couponCode),
    codeLast4: couponCode.slice(-4), label: 'Checkout coupon',
    status: 'ACTIVE', active: true, target: { type: 'PRODUCT', ids: [product.id] },
    discount: { type: 'PERCENT_BPS', valueMinorOrBps: 2000 },
    minEligibleMinor: 0, maxDiscountMinor: null, globalLimit: 1,
    perUserLimit: 1, redeemedCount: 0, startAt: null, endAt: null, revision: 1 });
  const requestV2 = `${requestId}-v2`;
  await db.doc(`users/${customer.user.uid}/orderRequests/${requestV2}`).set({
    schemaVersion: 2, status: 'PENDING',
    items: [{ productId: product.id, variantId: variant.id, quantity: 1 }],
    itemCount: 1, shippingAddress: { address: 'Private street' },
    recipient: { name: 'Private customer' }, payment: { method: 'COD' },
    acceptedTotalMinor: 800, couponCode, createdAt: Timestamp.now() });
  const checkoutV2 = await call('createOrder', customer.token, { requestId: requestV2 });
  assert.ok(checkoutV2.result?.orderId, JSON.stringify(checkoutV2));
  const orderV2Id = checkoutV2.result.orderId;
  const orderV2Ref = db.doc(`orders/${orderV2Id}`);
  const orderV2Before = (await orderV2Ref.get()).data();
  const lineV2Before = (await orderV2Ref.collection('items').doc('1').get()).data();
  const stockV2Before = (await inventory.get()).data();
  const couponBefore = (await couponRef.get()).data();
  const redemptionRef = db.doc(`couponRedemptions/${orderV2Id}`);
  const redemptionBefore = (await redemptionRef.get()).data();
  const movementRef = db.doc(`stockMovements/${movementId(customer.user.uid,
    requestV2, variant.id)}`);
  const movementBefore = (await movementRef.get()).data();
  assert.equal(orderV2Before.schemaVersion, 2);
  assert.equal(orderV2Before.payment.method, 'COD');
  assert.equal(orderV2Before.totalMinor, 800);
  assert.equal(orderV2Before.promotionDiscountMinor, 0);
  assert.equal(orderV2Before.couponDiscountMinor, 200);
  assert.equal(lineV2Before.promotionDiscountMinor, 0);
  assert.equal(lineV2Before.couponDiscountMinor, 200);
  assert.equal(couponBefore.redeemedCount, 1);
  assert.ok(redemptionBefore);
  assert.ok(movementBefore);
  assert.equal(stockV2Before.available, stockBefore.available - 1);
  const contributionV2 = await db.doc(`orderMetricContributions/${orderV2Id}`).get();
  assert.equal(contributionV2.get('totalMinor'), 800);
  assert.ok(Number.isInteger(contributionV2.get('sequence')));
  const issuedV2 = await db.doc(`orderMetricIssued/${contributionV2.get('lane')}`).get();
  assert.ok(issuedV2.get('issued') >= contributionV2.get('sequence'));
  assert.equal((await db.collection('orderMetricContributions').get()).size, 2);
  const pendingV2 = (await call('getAdminDashboard', admin.token,
    { days: 7 })).result?.sections?.orders;
  assert.equal(pendingV2.integrityState, 'VERIFIED_AS_OF');
  assert.equal(await processOne(db, 'g1', orderV2Id), 'APPLIED');
  assert.equal(await processOne(db, 'g1', orderV2Id), 'ALREADY_APPLIED');
  await advanceLane(db, 'g1', contributionV2.get('lane'));
  assert.equal((await certify(db)).state, 'VERIFIED_COMPLETE');
  const completeV2 = (await call('getAdminDashboard', admin.token,
    { days: 7 })).result?.sections?.orders;
  assert.equal(completeV2.integrityState, 'VERIFIED_COMPLETE');
  assert.equal(completeV2.totalPlacedOrders, 2);
  assert.equal(completeV2.placedOrderValue.minor, 1800);
  const operationV2 = `order-operation-v2-${prefix}`;
  const mutationV2 = { orderId: orderV2Id, action: 'MARK_PACKED',
    expectedRevision: 0, operationId: operationV2 };
  assert.ok((await call('listAdminOrders', admin.token,
    { status: 'CONFIRMED' })).result?.result?.items.some((item) => item.id === orderV2Id));
  assert.deepEqual((await call('getAdminOrder', admin.token,
    { orderId: orderV2Id })).result?.result?.allowedActions, ['MARK_PACKED', 'CANCEL_ORDER']);
  assert.equal((await call('getAdminOrder', customer.token,
    { orderId: orderV2Id })).error?.status, 'PERMISSION_DENIED');
  const packedV2 = await call('transitionAdminOrder', admin.token, mutationV2);
  assert.equal(packedV2.result?.result?.status, 'PACKED', JSON.stringify(packedV2));
  assert.equal(packedV2.result.result.revision, 1);
  assert.deepEqual((await call('transitionAdminOrder', admin.token,
    mutationV2)).result, packedV2.result);
  assert.deepEqual((await call('reconcileAdminOrderOperation', admin.token,
    { operationId: operationV2 })).result?.result?.result,
  packedV2.result.result);
  assert.equal((await call('listAdminOrderEvents', admin.token,
    { orderId: orderV2Id })).result?.result?.events?.length, 1);
  assert.equal((await db.doc(`adminAuditLogs/${operationV2}`).get()).exists, true);
  assert.equal((await db.doc(`orderOperationResults/${operationV2}`).get()).exists, true);
  assert.deepEqual((await orderV2Ref.collection('items').doc('1').get()).data(), lineV2Before);
  assert.equal((await orderV2Ref.get()).get('totalMinor'), orderV2Before.totalMinor);
  assert.deepEqual((await inventory.get()).data(), stockV2Before);
  assert.deepEqual((await couponRef.get()).data(), couponBefore);
  assert.deepEqual((await redemptionRef.get()).data(), redemptionBefore);
  assert.deepEqual((await movementRef.get()).data(), movementBefore);
  assert.equal((await call('createOrder', customer.token,
    { requestId: requestV2 })).result?.orderId, orderV2Id);
  assert.equal((await db.doc(`orderMetricContributions/${orderV2Id}`).get()).get('digest'),
    contributionV2.get('digest'));
  assert.equal((await db.collection('orderMetricContributions').get()).size, 2);
  const afterPackV2 = (await call('getAdminDashboard', admin.token,
    { days: 7 })).result?.sections?.orders;
  assert.equal(afterPackV2.totalPlacedOrders, completeV2.totalPlacedOrders);
  assert.deepEqual(afterPackV2.placedOrderValue, completeV2.placedOrderValue);
  assert.deepEqual(afterPackV2.activity, completeV2.activity);
  const corruptShards = Array.from({ length: 16 }, (_, lane) =>
    db.doc(`orderMetricTotals/g1/shards/${lane}`));
  await Promise.all(corruptShards.map((ref) => ref.set({ corrupt: true })));
  const request2 = `${requestId}-corrupt-counters`;
  await db.doc(`users/${customer.user.uid}/orderRequests/${request2}`).set({
    schemaVersion: 1, status: 'PENDING',
    items: [{ productId: product.id, variantId: variant.id, quantity: 1 }],
    itemCount: 1, shippingAddress: { address: 'Private street' },
    recipient: { name: 'Private customer' },
    payment: { method: 'COD' }, createdAt: Timestamp.now(),
  });
  const second = await call('createOrder', customer.token, { requestId: request2 });
  assert.ok(second.result?.orderId, JSON.stringify(second));
  assert.equal((await db.doc(`orderMetricContributions/${second.result.orderId}`).get()).exists, true);
  await Promise.all(corruptShards.map((ref) => ref.delete()));
  const request3 = `${requestId}-missing-ledgers`;
  const thirdRef = db.doc(`users/${customer.user.uid}/orderRequests/${request3}`);
  await thirdRef.set({ schemaVersion: 1, status: 'PENDING',
    items: [{ productId: product.id, variantId: variant.id, quantity: 1 }],
    itemCount: 1, shippingAddress: { address: 'Private street' },
    recipient: { name: 'Private customer' },
    payment: { method: 'COD' }, createdAt: Timestamp.now() });
  const issuedRefs = Array.from({ length: 16 }, (_, lane) => db.doc(`orderMetricIssued/${lane}`));
  const issuedBefore = await db.getAll(...issuedRefs);
  await Promise.all(issuedRefs.map((ref) => ref.delete()));
  const stockAtFailure = (await inventory.get()).get('available');
  const rejected = await call('createOrder', customer.token, { requestId: request3 });
  assert.ok(rejected.error, JSON.stringify(rejected));
  assert.equal((await inventory.get()).get('available'), stockAtFailure);
  assert.equal((await thirdRef.get()).get('status'), 'PENDING');
  await Promise.all(issuedRefs.map((ref, lane) => ref.create(issuedBefore[lane].data())));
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
