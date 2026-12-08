'use strict';

const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const inventory = require('./inventory-callables');
const { inspectPage, backfillPage, CHECKPOINT } = require('./inventory-migration');
const { refreshProductAvailability } = require('./inventory-projection');
const { movementId } = require('./inventory-checkout');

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
  const checkout = async (requestId, lines) => {
    await db.doc(`users/${user.uid}/orderRequests/${requestId}`).set({ schemaVersion: 1,
      status: 'PENDING', items: lines, itemCount: lines.reduce((n, item) => n + item.quantity, 0),
      shippingAddress: { address: 'Test Street' }, recipient: { name: 'Test User' },
      payment: { method: 'COD' }, createdAt: Timestamp.now() });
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
  assert.equal(replay.error?.status, 'FAILED_PRECONDITION');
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
  console.log('C5.4 inventory emulator integration passed');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
