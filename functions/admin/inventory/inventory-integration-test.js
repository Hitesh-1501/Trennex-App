'use strict';

const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const inventory = require('./inventory-callables');
const orders = require('../orders/order-callables');
const { inspectPage, backfillPage, CHECKPOINT } = require('./inventory-migration');
const { refreshProductAvailability } = require('./inventory-projection');
const { movementId } = require('./inventory-checkout');
const { codeHash } = require('../marketing/coupon-repository');
const { buildDashboard } = require('../dashboard/dashboard-service');
const { initializeEmptyLedgers } = require('../dashboard/order-metrics/metric-initialization');
const { openDemoAdmission } = require('../checkout-admission-test-helper');

const projectId = 'demo-trennex';
const host = process.env.TRENNEX_FUNCTIONS_EMULATOR_HOST || '127.0.0.1:5001';
const request = (data) => ({ data, auth: { uid: 'inventory-admin',
  token: { trennexRole: 'admin' } },
rawRequest: { headers: { authorization: 'Bearer test-token' } } });
const adjustment = (variantId, revision, operationId, mode, value) => ({
  variantId, expectedRevision: revision, operationId, mode,
  ...(mode === 'DELTA' ? { deltaOnHand: value } : { targetOnHand: value }),
  reasonCode: mode === 'SET' ? 'COUNT_CORRECTION'
    : value > 0 ? 'RECEIPT' : 'DAMAGE', note: 'Emulator test',
});

async function main() {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required');
  initializeApp({ projectId });
  const db = getFirestore();
  await initializeEmptyLedgers(db);
  await openDemoAdmission(db);
  const auth = getAuth();
  const services = { db, auth: {
    verifyIdToken: async () => ({ uid: 'inventory-admin', trennexRole: 'admin' }),
    getUser: async () => ({ disabled: false,
      customClaims: { trennexRole: 'admin' } }),
  } };
  const grant = db.doc('adminRoleGrants/inventory-admin');
  await grant.set({ targetUid: 'inventory-admin', version: 1, active: true,
    operationState: 'SUCCEEDED', scopes: ['inventory'] });
  const product = db.doc('products/inventory-product');
  await product.set({ status: 'ACTIVE', legacyId: 54321, name: 'Inventory Product',
    availability: 'OUT_OF_STOCK' });
  const firstVariant = product.collection('variants').doc('inventory-var-a');
  const secondVariant = product.collection('variants').doc('inventory-var-b');
  await firstVariant.set({ productId: product.id, sku: 'INV-A', name: 'Standard',
    active: true, priceMinor: 100, mrpMinor: 120 });
  await secondVariant.set({ productId: product.id, sku: 'INV-B', name: 'Large',
    active: true, priceMinor: 100, mrpMinor: 120 });
  await db.doc(`inventory/${firstVariant.id}`).set({ productId: product.id,
    variantId: firstVariant.id, onHand: 10, reserved: 2, available: 8,
    lowStockThreshold: 5, revision: 1, updatedAt: Timestamp.now() });
  await db.doc(`inventory/${secondVariant.id}`).set({ productId: product.id,
    variantId: secondVariant.id, onHand: 0, reserved: 0, available: 0,
    lowStockThreshold: 5, updatedAt: Timestamp.now() });

  const listed = await inventory.listAdminInventory(request({ productId: product.id,
    limit: 1 }), services);
  assert.equal(listed.result.items.length, 1);
  assert.ok(listed.result.nextCursor);
  const next = await inventory.listAdminInventory(request({ productId: product.id,
    limit: 1, cursor: listed.result.nextCursor }), services);
  assert.equal(next.result.items.length, 1);
  assert.notEqual(listed.result.items[0].variantId, next.result.items[0].variantId);
  assert.equal((await inventory.listAdminInventory(request({ stockState: 'OUT_OF_STOCK' }),
    services)).result.items[0].variantId, secondVariant.id);
  assert.equal((await inventory.listAdminInventory(request({ skuPrefix: 'INV-A' }),
    services)).result.items[0].variantId, firstVariant.id);
  assert.equal((await inventory.getAdminInventory(request({ variantId: secondVariant.id }),
    services)).result.inventory.revision, 0);
  await assert.rejects(inventory.listAdminInventory({ data: {}, auth: null }, services),
    { code: 'unauthenticated' });
  assert.equal((await inventory.reconcileAdminInventoryOperation(request({
    operationId: 'inventory-never-issued' }), services)).result.state, 'UNCONFIRMED');

  const add = adjustment(firstVariant.id, 1, 'inventory-add-001', 'DELTA', 4);
  const added = await inventory.adjustAdminStock(request(add), services);
  assert.equal(added.result.inventory.onHand, 14);
  assert.equal(added.result.inventory.available, 12);
  assert.deepEqual(await inventory.adjustAdminStock(request(add), services), added);
  await assert.rejects(inventory.adjustAdminStock(request({ ...add, deltaOnHand: 5 }), services),
    { code: 'already-exists' });
  assert.equal((await inventory.reconcileAdminInventoryOperation(request({
    operationId: add.operationId }), services)).result.state, 'COMMITTED');
  assert.equal((await db.doc(`stockMovements/${add.operationId}`).get()).get('kind'), 'RECEIPT');
  assert.equal((await db.doc(`adminAuditLogs/${add.operationId}`).get()).exists, true);
  assert.equal((await db.doc(`inventoryOperationResults/${add.operationId}`).get()).exists, true);
  assert.equal((await inventory.listAdminStockMovements(request({ variantId: firstVariant.id }),
    services)).result.items[0].id, add.operationId);
  assert.equal((await inventory.listAdminStockMovements(request({
    variantId: firstVariant.id, limit: 1 }), services)).result.items.length, 1);
  await assert.rejects(inventory.adjustAdminStock(request(adjustment(firstVariant.id,
    1, 'inventory-stale-001', 'DELTA', -1)), services), { code: 'aborted' });
  await assert.rejects(inventory.adjustAdminStock(request(adjustment(firstVariant.id,
    2, 'inventory-reserved-001', 'SET', 1)), services), { code: 'failed-precondition' });
  const remove = adjustment(firstVariant.id, 2, 'inventory-remove-001', 'DELTA', -3);
  assert.equal((await inventory.adjustAdminStock(request(remove), services))
    .result.inventory.onHand, 11);
  assert.equal((await db.doc(`stockMovements/${remove.operationId}`).get()).get('kind'), 'REMOVAL');
  await firstVariant.update({ active: false });
  await assert.rejects(inventory.adjustAdminStock(request(adjustment(firstVariant.id,
    3, 'inventory-inactive-delta', 'DELTA', 1)), services), { code: 'failed-precondition' });
  const correction = adjustment(firstVariant.id, 3, 'inventory-correct-001', 'SET', 8);
  assert.equal((await inventory.adjustAdminStock(request(correction), services))
    .result.inventory.active, false);
  assert.equal((await db.doc(`stockMovements/${correction.operationId}`).get())
    .get('kind'), 'CORRECTION');
  assert.equal((await firstVariant.get()).get('active'), false);
  await firstVariant.update({ active: true });

  const current = (await db.doc(`inventory/${firstVariant.id}`).get()).get('revision');
  const contenders = await Promise.allSettled([
    inventory.adjustAdminStock(request(adjustment(firstVariant.id, current,
      'inventory-race-a', 'DELTA', 1)), services),
    inventory.adjustAdminStock(request(adjustment(firstVariant.id, current,
      'inventory-race-b', 'DELTA', 1)), services),
  ]);
  assert.equal(contenders.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(contenders.filter((item) => item.status === 'rejected').length, 1);
  await grant.update({ active: false });
  await assert.rejects(inventory.adjustAdminStock(request(adjustment(firstVariant.id,
    current + 1, 'inventory-revoked', 'DELTA', 1)), services),
  { code: 'permission-denied' });
  await grant.update({ active: true });
  await grant.update({ version: 2 });
  await assert.rejects(inventory.listAdminInventory(request({ productId: product.id,
    limit: 1, cursor: listed.result.nextCursor }), services), { code: 'invalid-argument' });
  await grant.update({ version: 1 });

  // Migration dry-run is read-only; a second apply replays safely from checkpoint.
  const beforeMigration = await db.doc(`inventory/${secondVariant.id}`).get();
  const inspect = await inspectPage(db);
  assert.equal(inspect.missingRevision >= 1, true);
  assert.deepEqual(inspect.issues, []);
  const dry = await backfillPage(db, { projectId });
  assert.equal(dry.mode, 'DRY_RUN');
  assert.equal((await db.doc(`inventory/${secondVariant.id}`).get()).get('revision'), undefined);
  const applied = await backfillPage(db, { projectId, apply: true,
    confirmation: `BACKFILL-INVENTORY-REVISION:${projectId}` });
  assert.equal(applied.applied, 1);
  const afterMigration = await db.doc(`inventory/${secondVariant.id}`).get();
  assert.equal(afterMigration.get('revision'), 1);
  assert.equal(afterMigration.get('onHand'), beforeMigration.get('onHand'));
  assert.equal(afterMigration.get('available'), beforeMigration.get('available'));
  assert.equal((await backfillPage(db, { projectId, apply: true,
    confirmation: `BACKFILL-INVENTORY-REVISION:${projectId}` })).applied, 0);
  assert.equal((await db.doc(CHECKPOINT).get()).get('complete'), true);
  // Simulate a crash after writes but before checkpoint persistence. Replaying
  // the same page must preserve the stock and avoid another revision bump.
  await db.doc(CHECKPOINT).delete();
  assert.equal((await backfillPage(db, { projectId, apply: true,
    confirmation: `BACKFILL-INVENTORY-REVISION:${projectId}` })).applied, 0);
  assert.equal((await db.doc(`inventory/${secondVariant.id}`).get()).get('revision'), 1);
  const projection = await refreshProductAvailability(db, product.id);
  assert.equal(projection.availability, 'LOW_STOCK');
  assert.equal((await product.get()).get('availability'), 'LOW_STOCK');
  await firstVariant.update({ active: false });
  assert.equal((await refreshProductAvailability(db, product.id)).availability,
    'OUT_OF_STOCK');
  // Duplicate and delayed trigger deliveries read current inventory, never
  // replay an older event's quantities into the product projection.
  assert.equal((await refreshProductAvailability(db, product.id)).availability,
    'OUT_OF_STOCK');
  assert.equal((await require('./reconcile-availability').inspect(db, product.id)).expected,
    'OUT_OF_STOCK');
  await firstVariant.update({ active: true });
  assert.equal((await refreshProductAvailability(db, product.id)).availability,
    'LOW_STOCK');
  await db.doc(`inventory/${secondVariant.id}`).update({ onHand: 20,
    available: 20, revision: 2 });
  assert.equal((await refreshProductAvailability(db, product.id)).availability,
    'IN_STOCK');
  await secondVariant.update({ active: false });
  assert.equal((await refreshProductAvailability(db, product.id)).availability,
    'LOW_STOCK');
  const finalFirst = await db.doc(`inventory/${firstVariant.id}`).get();
  await finalFirst.ref.update({ onHand: 2, available: 0,
    revision: finalFirst.get('revision') + 1 });
  assert.equal((await refreshProductAvailability(db, product.id)).availability,
    'OUT_OF_STOCK');

  // Actual checkout callable shares the same Firestore revision. Two concurrent
  // purchases cannot oversell, and a concurrent admin adjustment cannot be lost.
  const user = await auth.createUser({ email: `inventory-${Date.now()}@example.test`,
    password: 'test-password-123' });
  const tokenResponse = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
    + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-trennex', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: user.email, password: 'test-password-123',
      returnSecureToken: true }),
  });
  const token = (await tokenResponse.json()).idToken;
  assert.ok(token);
  const checkout = async (requestId, lines, extra = {}) => {
    await db.doc(`users/${user.uid}/orderRequests/${requestId}`).set({ schemaVersion:
      extra.acceptedTotalMinor === undefined ? 1 : 2,
      status: 'PENDING', items: lines, itemCount: lines.reduce((n, item) => n + item.quantity, 0),
      shippingAddress: { address: 'Test Street' }, recipient: { name: 'Test User' },
      payment: { method: 'COD' }, createdAt: Timestamp.now(), ...extra });
    const response = await fetch(`http://${host}/${projectId}/asia-south1/createOrder`, {
      method: 'POST', headers: { 'content-type': 'application/json',
        Authorization: `Bearer ${token}` }, body: JSON.stringify({ data: { requestId } }),
    });
    return response.json();
  };
  const checkoutProduct = db.doc('products/inventory-checkout-product');
  await checkoutProduct.set({ status: 'ACTIVE', legacyId: 54322,
    name: 'Checkout Product', availability: 'IN_STOCK',
    thumbnail: { url: 'https://example.test/image.png' } });
  const checkoutVariant = checkoutProduct.collection('variants').doc('checkout-var');
  await checkoutVariant.set({ productId: checkoutProduct.id, active: true,
    sku: 'CHECKOUT-SKU', name: 'Standard', priceMinor: 100, mrpMinor: 120,
    attributes: {} });
  const checkoutInventory = db.doc(`inventory/${checkoutVariant.id}`);
  await checkoutInventory.set({ productId: checkoutProduct.id, variantId: checkoutVariant.id,
    onHand: 5, reserved: 0, available: 5, lowStockThreshold: 5,
    revision: 1, updatedAt: Timestamp.now() });
  const checkoutRequestId = 'inventory-checkout-001';
  const result = await checkout(checkoutRequestId, [
    { productId: checkoutProduct.id, variantId: checkoutVariant.id, quantity: 1 },
    { productId: checkoutProduct.id, variantId: checkoutVariant.id, quantity: 1 },
  ]);
  assert.ok(result.result?.orderId, JSON.stringify(result));
  assert.equal((await checkoutInventory.get()).get('onHand'), 3);
  assert.equal((await checkoutInventory.get()).get('revision'), 2);
  const checkoutMovement = await db.doc(`stockMovements/${movementId(user.uid,
    checkoutRequestId, checkoutVariant.id)}`).get();
  assert.equal(checkoutMovement.get('deltaOnHand'), -2);
  assert.equal(checkoutMovement.get('afterRevision'), 2);
  const replay = await fetch(`http://${host}/${projectId}/asia-south1/createOrder`, {
    method: 'POST', headers: { 'content-type': 'application/json',
      Authorization: `Bearer ${token}` },
    body: JSON.stringify({ data: { requestId: checkoutRequestId } }),
  }).then((response) => response.json());
  assert.equal(replay.result?.orderId, result.result.orderId);
  assert.equal((await db.doc(`stockMovements/${checkoutMovement.id}`).get()).exists, true);
  const raceAdjustment = adjustment(checkoutVariant.id, 2, 'inventory-checkout-race',
    'DELTA', -1);
  const raceRequestId = 'inventory-checkout-race-request';
  const [adminRace, checkoutRace] = await Promise.allSettled([
    inventory.adjustAdminStock(request(raceAdjustment), services),
    checkout(raceRequestId, [{ productId: checkoutProduct.id,
      variantId: checkoutVariant.id, quantity: 2 }]),
  ]);
  assert.equal(checkoutRace.status, 'fulfilled');
  const raced = checkoutRace.value;
  assert.ok(raced.result?.orderId, JSON.stringify(raced));
  const stockAfterRace = (await checkoutInventory.get()).data();
  assert.ok(stockAfterRace.onHand >= 0 && stockAfterRace.available >= 0);
  assert.equal(stockAfterRace.available, stockAfterRace.onHand);
  if (adminRace.status === 'fulfilled') {
    assert.equal(stockAfterRace.onHand, 0);
    assert.equal(stockAfterRace.revision, 4);
  } else {
    assert.equal(adminRace.reason.code, 'aborted');
    assert.equal(stockAfterRace.onHand, 1);
    assert.equal(stockAfterRace.revision, 3);
  }
  await checkoutInventory.update({ onHand: 50, available: 50,
    revision: stockAfterRace.revision + 1 });
  const maxRequestId = 'inventory-max-checkout';
  const line = { productId: checkoutProduct.id, variantId: checkoutVariant.id,
    quantity: 1 };
  const maxResult = await checkout(maxRequestId, Array.from({ length: 50 }, () => line));
  assert.ok(maxResult.result?.orderId, JSON.stringify(maxResult));
  assert.equal((await checkoutInventory.get()).get('onHand'), 0);
  assert.equal((await db.doc(`stockMovements/${movementId(user.uid,
    maxRequestId, checkoutVariant.id)}`).get()).get('deltaOnHand'), -50);
  const tooLarge = await checkout('inventory-51-lines',
    Array.from({ length: 51 }, () => line));
  assert.equal(tooLarge.error?.status, 'INVALID_ARGUMENT');
  const zero = await checkout('inventory-zero-stock', [line]);
  assert.equal(zero.error?.status, 'FAILED_PRECONDITION');
  const afterMax = await checkoutInventory.get();
  await checkoutInventory.update({ onHand: 3, available: 3,
    revision: afterMax.get('revision') + 1 });
  const purchases = await Promise.all([
    checkout('inventory-concurrent-a', [{ ...line, quantity: 2 }]),
    checkout('inventory-concurrent-b', [{ ...line, quantity: 2 }]),
  ]);
  assert.equal(purchases.filter((item) => item.result?.orderId).length, 1);
  assert.equal(purchases.filter((item) => item.error?.status === 'FAILED_PRECONDITION').length, 1);
  assert.equal((await checkoutInventory.get()).get('onHand'), 1);
  const finalMovementA = await db.doc(`stockMovements/${movementId(user.uid,
    'inventory-concurrent-a', checkoutVariant.id)}`).get();
  const finalMovementB = await db.doc(`stockMovements/${movementId(user.uid,
    'inventory-concurrent-b', checkoutVariant.id)}`).get();
  assert.equal(Number(finalMovementA.exists) + Number(finalMovementB.exists), 1);
  await checkoutInventory.update({ onHand: 10, available: 10,
    revision: (await checkoutInventory.get()).get('revision') + 1 });
  await db.doc('marketingCampaigns/cmp_checkout_66').set({ schemaVersion: 2,
    label: 'Checkout offer', kind: 'STANDARD', status: 'PUBLISHED', active: true,
    target: { type: 'PRODUCT', ids: [checkoutProduct.id] }, priority: 10,
    discount: { type: 'PERCENT_BPS', valueMinorOrBps: 1000 },
    minEligibleMinor: 0, maxDiscountMinor: null, startAt: null, endAt: null,
    revision: 1 });
  const quoted = await fetch(`http://${host}/${projectId}/asia-south1/getCheckoutQuote`, {
    method: 'POST', headers: { 'content-type': 'application/json',
      Authorization: `Bearer ${token}` },
    body: JSON.stringify({ data: { cart: [line] } }),
  }).then((response) => response.json());
  assert.equal(quoted.result?.result?.totalMinor, 90, JSON.stringify(quoted));
  assert.equal(quoted.result?.result?.lines[0].campaignLabel, 'Checkout offer');
  const currentOrder = await checkout('inventory-c6-promotion', [line], { acceptedTotalMinor: 90 });
  assert.ok(currentOrder.result?.orderId, JSON.stringify(currentOrder));
  const promotedOrder = await db.doc(`orders/${currentOrder.result.orderId}`).get();
  assert.equal(promotedOrder.get('pricingVersion'), 2);
  assert.equal(promotedOrder.get('discountMinor'), 20);
  assert.equal(promotedOrder.get('promotionDiscountMinor'), 10);
  assert.equal(promotedOrder.get('totalMinor'), 90);
  const replay66 = await fetch(`http://${host}/${projectId}/asia-south1/createOrder`, {
    method: 'POST', headers: { 'content-type': 'application/json',
      Authorization: `Bearer ${token}` },
    body: JSON.stringify({ data: { requestId: 'inventory-c6-promotion' } }),
  }).then((response) => response.json());
  assert.equal(replay66.result?.orderId, currentOrder.result.orderId);
  assert.equal((await checkoutInventory.get()).get('onHand'), 9);
  await db.doc(`users/${user.uid}/orderRequests/inventory-c6-promotion`)
    .update({ acceptedTotalMinor: 91 });
  const tampered = await fetch(`http://${host}/${projectId}/asia-south1/createOrder`, {
    method: 'POST', headers: { 'content-type': 'application/json',
      Authorization: `Bearer ${token}` },
    body: JSON.stringify({ data: { requestId: 'inventory-c6-promotion' } }),
  }).then((response) => response.json());
  assert.equal(tampered.error?.status, 'FAILED_PRECONDITION');
  const priceIncrease = await checkout('inventory-c6-price-increase', [line],
    { acceptedTotalMinor: 89 });
  assert.equal(priceIncrease.error?.status, 'FAILED_PRECONDITION');
  assert.equal((await checkoutInventory.get()).get('onHand'), 9);
  const couponCode = 'TNC6CHECKOUTCODE';
  await db.doc(`couponCodes/${codeHash(couponCode)}`).set({ couponId: 'cpn_checkout_66' });
  await db.doc('coupons/cpn_checkout_66').set({ schemaVersion: 2,
    codeHash: codeHash(couponCode), codeLast4: 'CODE',
    label: 'Checkout coupon', status: 'ACTIVE', active: true,
    target: { type: 'PRODUCT', ids: [checkoutProduct.id] },
    discount: { type: 'PERCENT_BPS', valueMinorOrBps: 2000 },
    minEligibleMinor: 0, maxDiscountMinor: null, globalLimit: 1,
    perUserLimit: 1, redeemedCount: 0, startAt: null, endAt: null, revision: 1 });
  const discounted = await checkout('inventory-c6-coupon', [line],
    { acceptedTotalMinor: 80, couponCode });
  assert.ok(discounted.result?.orderId, JSON.stringify(discounted));
  const couponOrder = await db.doc(`orders/${discounted.result.orderId}`).get();
  assert.equal(couponOrder.get('totalMinor'), 80);
  assert.equal(couponOrder.get('promotionDiscountMinor'), 0);
  assert.equal(couponOrder.get('couponDiscountMinor'), 20);
  assert.equal((await db.doc('coupons/cpn_checkout_66').get()).get('redeemedCount'), 1);
  assert.equal((await db.doc(`couponRedemptions/${discounted.result.orderId}`).get()).exists, true);
  await grant.update({ version: 2, scopes: ['inventory', 'orders'] });
  const stockBeforePack = (await checkoutInventory.get()).data();
  const couponBeforePack = (await db.doc('coupons/cpn_checkout_66').get()).data();
  const redemptionBeforePack = (await db.doc(`couponRedemptions/${discounted.result.orderId}`).get()).data();
  const dashboardBeforePack = (await buildDashboard(db, ['orders'],
    { days: 7, lowStockThreshold: 5 }, Date.now())).sections.orders;
  for (const [orderId, suffix, total] of [
    [currentOrder.result.orderId, 'promotion', 90],
    [discounted.result.orderId, 'coupon', 80],
  ]) {
    const target = db.doc(`orders/${orderId}`);
    const original = (await target.get()).data();
    const itemsBefore = (await target.collection('items').get()).docs.map((doc) => doc.data());
    const packed = await orders.transitionAdminOrder(request({ orderId,
      action: 'MARK_PACKED', expectedRevision: 0,
      operationId: `inventory-c722-${suffix}` }), services);
    assert.equal(packed.result.revision, 1);
    assert.equal((await target.get()).get('totalMinor'), total);
    assert.equal((await target.get()).get('status'), 'PACKED');
    assert.deepEqual((await target.collection('items').get()).docs.map((doc) => doc.data()),
      itemsBefore);
    for (const field of ['subtotalMinor', 'discountMinor', 'promotionDiscountMinor',
      'couponDiscountMinor', 'payment', 'userId', 'placedAt']) {
      assert.deepEqual((await target.get()).get(field), original[field]);
    }
  }
  const dashboardAfterPack = (await buildDashboard(db, ['orders'],
    { days: 7, lowStockThreshold: 5 }, Date.now())).sections.orders;
  assert.equal(dashboardAfterPack.totalPlacedOrders, dashboardBeforePack.totalPlacedOrders);
  assert.equal(dashboardAfterPack.nonCancelledOrders, dashboardBeforePack.nonCancelledOrders);
  assert.deepEqual(dashboardAfterPack.activity, dashboardBeforePack.activity);
  assert.deepEqual(dashboardAfterPack.placedOrderValue, dashboardBeforePack.placedOrderValue);
  assert.deepEqual((await checkoutInventory.get()).data(), stockBeforePack);
  assert.deepEqual((await db.doc('coupons/cpn_checkout_66').get()).data(), couponBeforePack);
  assert.deepEqual((await db.doc(`couponRedemptions/${discounted.result.orderId}`).get()).data(),
    redemptionBeforePack);
  const exhausted = await checkout('inventory-c6-coupon-exhausted', [line],
    { acceptedTotalMinor: 80, couponCode });
  assert.equal(exhausted.error?.status, 'FAILED_PRECONDITION');
  assert.equal((await checkoutInventory.get()).get('onHand'), 8);
  const concurrentId = 'inventory-c6-concurrent-same-id';
  await db.doc(`users/${user.uid}/orderRequests/${concurrentId}`).set({ schemaVersion: 2,
    status: 'PENDING', items: [line], itemCount: 1,
    shippingAddress: { address: 'Test Street' }, recipient: { name: 'Test User' },
    payment: { method: 'COD' }, acceptedTotalMinor: 90, createdAt: Timestamp.now() });
  const sameRequest = () => fetch(`http://${host}/${projectId}/asia-south1/createOrder`, {
    method: 'POST', headers: { 'content-type': 'application/json',
      Authorization: `Bearer ${token}` },
    body: JSON.stringify({ data: { requestId: concurrentId } }),
  }).then((response) => response.json());
  const concurrent = await Promise.all([sameRequest(), sameRequest()]);
  assert.ok(concurrent[0].result?.orderId, JSON.stringify(concurrent));
  assert.equal(concurrent[0].result.orderId, concurrent[1].result?.orderId);
  assert.equal((await checkoutInventory.get()).get('onHand'), 7);
  console.log('C5.4 inventory emulator integration passed');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
