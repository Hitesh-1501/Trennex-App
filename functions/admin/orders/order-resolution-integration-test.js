'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { initializeEmptyLedgers, finishScan, beginRebuild, activateRebuild } =
  require('../dashboard/order-metrics/metric-initialization');
const { processOne, advanceLane } = require('../dashboard/order-metrics/metric-processor');
const { certify } = require('../dashboard/order-metrics/metric-certification');
const reconciliation = require('../dashboard/order-metrics/metric-reconciliation');
const { cancellationId, receiptId } = require('../dashboard/order-metrics/metric-policy');
const { mutate, reconcile } = require('./order-resolution');

async function main() {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const auth = getAuth();
  const token = randomUUID().replaceAll('-', '').slice(0, 12);
  async function identity(role) {
    const email = `c75-${role}-${token}@example.test`;
    const user = await auth.createUser({ email, password: 'test-password-123' });
    if (role === 'admin') await auth.setCustomUserClaims(user.uid, { trennexRole: 'admin' });
    const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
      + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-trennex', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'test-password-123', returnSecureToken: true }),
    });
    assert.ok(response.ok);
    return { uid: user.uid, token: (await response.json()).idToken };
  }
  const customerIdentity = await identity('customer');
  const otherIdentity = await identity('other');
  const adminIdentity = await identity('admin');
  const customer = { type: 'CUSTOMER', uid: customerIdentity.uid };
  const other = { type: 'CUSTOMER', uid: otherIdentity.uid };
  const admin = { type: 'ADMIN', uid: adminIdentity.uid, grantVersion: 1 };
  const host = process.env.TRENNEX_FUNCTIONS_EMULATOR_HOST || '127.0.0.1:5001';
  async function call(name, identity, data) {
    const response = await fetch(`http://${host}/demo-trennex/asia-south1/${name}`, {
      method: 'POST', headers: { 'content-type': 'application/json',
        authorization: `Bearer ${identity.token}` }, body: JSON.stringify({ data }),
    });
    return response.json();
  }
  await db.doc(`adminRoleGrants/${admin.uid}`).set({ targetUid: admin.uid,
    active: true, operationState: 'SUCCEEDED', version: 1, scopes: ['orders'] });
  await initializeEmptyLedgers(db);
  const productId = `prd_${token}`; const variantId = `var_${token}`;
  await db.doc(`products/${productId}`).set({ status: 'ACTIVE' });
  await db.doc(`products/${productId}/variants/${variantId}`).set({
    productId, active: true });
  const inventory = db.doc(`inventory/${variantId}`);
  await inventory.set({ productId, variantId, onHand: 8, available: 8,
    reserved: 0, lowStockThreshold: 1, revision: 1 });
  const placedAt = Timestamp.fromDate(new Date('2026-12-19T23:59:50Z'));
  const line = { productId, variantId, sku: 'SKU-1', name: 'Saree', quantity: 1,
    unitPriceMinor: 1000, unitMrpMinor: 1200, discountMinor: 200,
    lineTotalMinor: 1000, returnPolicy: '7-day return' };
  function base(id, status = 'CONFIRMED') {
    const value = { schemaVersion: 1, orderNumber: `TNX-${id.replaceAll('_', '-').toUpperCase()}`,
      userId: customer.uid, status, currency: 'INR', subtotalMinor: 1000,
      discountMinor: 200, shippingMinor: 0, taxMinor: 0, totalMinor: 1000,
      payment: { method: 'COD' }, itemCount: 1, placedAt, updatedAt: Timestamp.now(),
      shippingAddress: { address: 'Private street' }, recipient: { name: 'Customer' } };
    return value;
  }
  const cancelRef = db.doc(`orders/ord_${token}_cancel`);
  await cancelRef.set(base(cancelRef.id));
  await cancelRef.collection('items').doc('1').set(line);
  assert.equal((await finishScan(db, undefined, true)).state, 'ACTIVE');
  const placement = await db.doc(`orderMetricContributions/${cancelRef.id}`).get();
  assert.equal(placement.exists, true);
  const originalDigest = placement.get('digest');
  const input = { orderId: cancelRef.id, action: 'CANCEL_ORDER',
    expectedRevision: 0, operationId: `op_${token}_cancel`, reasonCode: 'CHANGED_MIND' };
  const customerDetail = await call('getCustomerOrderResolution', customerIdentity,
    { orderId: cancelRef.id });
  assert.deepEqual(customerDetail.result?.result?.allowedActions, ['CANCEL_ORDER'],
    JSON.stringify(customerDetail));
  assert.equal((await call('getCustomerOrderResolution', otherIdentity,
    { orderId: cancelRef.id })).error?.status, 'NOT_FOUND');
  await assert.rejects(mutate(db, other, input), { code: 'permission-denied' });
  const resolved = await call('resolveCustomerOrder', customerIdentity, input);
  assert.equal(resolved.result?.result?.status, 'CANCELLED', JSON.stringify(resolved));
  const result = resolved.result.result;
  assert.equal(result.status, 'CANCELLED');
  assert.deepEqual(await mutate(db, customer, input), result);
  assert.deepEqual((await call('resolveCustomerOrder', customerIdentity, input)).result?.result,
    result);
  assert.deepEqual((await call('reconcileCustomerOrderResolution', customerIdentity,
    { operationId: input.operationId })).result?.result,
  { state: 'COMMITTED', result });
  assert.deepEqual(await reconcile(db, customer, input.operationId),
    { state: 'COMMITTED', result });
  await assert.rejects(mutate(db, other, { ...input, operationId: `op_${token}_other` }),
    { code: 'permission-denied' });
  await assert.rejects(mutate(db, customer, { ...input, expectedRevision: 1,
    operationId: `op_${token}_second` }),
    { code: 'failed-precondition' });
  const after = (await cancelRef.get()).data();
  assert.equal(after.totalMinor, 1000);
  assert.equal(after.payment.method, 'COD');
  assert.equal(after.simulatedRefund.status, 'NOT_APPLICABLE_UNPAID_COD');
  assert.equal(after.simulatedRefund.processedMinor, 0);
  assert.equal((await inventory.get()).get('onHand'), 9);
  assert.equal((await db.doc(`orderMetricContributions/${cancelRef.id}`).get()).get('digest'),
    originalDigest);
  const deltaId = cancellationId(cancelRef.id);
  const delta = await db.doc(`orderMetricContributions/${deltaId}`).get();
  assert.equal(delta.get('placementDigest'), originalDigest);
  assert.equal(delta.get('day'), '2026-12-19');
  assert.ok(delta.get('cancelledAt').toMillis() > placedAt.toMillis());
  assert.notEqual((await certify(db)).state, 'VERIFIED_COMPLETE');
  await db.doc(`orderMetricContributions/${deltaId}`).update({ digest: '0'.repeat(64) });
  await assert.rejects(processOne(db, 'g1', deltaId), /CANCELLATION_DIGEST_MISMATCH/);
  await db.doc(`orderMetricContributions/${deltaId}`).update({ digest: delta.get('digest') });
  await db.doc(`orderMetricContributions/${cancelRef.id}`).delete();
  await assert.rejects(processOne(db, 'g1', deltaId), /MISSING_PLACEMENT_CONTRIBUTION/);
  await db.doc(`orderMetricContributions/${cancelRef.id}`).set(placement.data());
  await assert.rejects(processOne(db, 'g1', deltaId), /PLACEMENT_NOT_APPLIED/);
  assert.equal(await processOne(db, 'g1', cancelRef.id), 'APPLIED');
  const concurrent = await Promise.all([processOne(db, 'g1', deltaId),
    processOne(db, 'g1', deltaId)]);
  assert.deepEqual(concurrent.sort(), ['ALREADY_APPLIED', 'APPLIED']);
  assert.equal(await processOne(db, 'g1', deltaId), 'ALREADY_APPLIED');
  const receiptRef = db.doc(`orderMetricReceipts/${receiptId('g1', placement.get('lane'),
    delta.get('sequence'))}`);
  await receiptRef.update({ digest: '0'.repeat(64) });
  await assert.rejects(processOne(db, 'g1', deltaId), /CONFLICTING_RECEIPT/);
  await receiptRef.update({ digest: delta.get('digest') });
  await advanceLane(db, 'g1', placement.get('lane'));
  const certified = await certify(db);
  assert.equal(certified.state, 'VERIFIED_COMPLETE');
  const totals = (await db.doc(`orderMetricTotals/g1/shards/${placement.get('lane')}`).get()).data();
  assert.equal(totals.placedCount, 1);
  assert.equal(totals.placedValueMinor, 1000);
  assert.equal(totals.cancelledCount, 1);
  assert.equal(totals.cancelledValueMinor, 1000);
  let checkpoint = reconciliation.fresh('g1');
  while (checkpoint.phase !== 'DONE') checkpoint = await reconciliation.step(db, checkpoint);
  assert.deepEqual(checkpoint.issues, {});
  assert.equal(checkpoint.placementContributionsByLane[placement.get('lane')], 1);
  assert.equal(checkpoint.cancellationContributionsByLane[placement.get('lane')], 1);
  assert.equal((await reconciliation.verify(db, checkpoint)).state, 'RECONCILED');
  assert.equal((await beginRebuild(db, 'g2')).state, 'INITIALIZING');
  assert.equal((await finishScan(db, 'g2', true)).state, 'ACTIVE');
  await assert.rejects(activateRebuild(db, 'g2'), /CANDIDATE_NOT_CERTIFIED/);
  assert.equal(await processOne(db, 'g2', cancelRef.id), 'APPLIED');
  assert.equal(await processOne(db, 'g2', deltaId), 'APPLIED');
  await advanceLane(db, 'g2', placement.get('lane'));
  const candidate = await certify(db, { generation: 'g2' });
  assert.equal(candidate.state, 'VERIFIED_COMPLETE');
  checkpoint = reconciliation.fresh('g2');
  while (checkpoint.phase !== 'DONE') checkpoint = await reconciliation.step(db, checkpoint);
  assert.deepEqual(checkpoint.issues, {});
  await reconciliation.verify(db, checkpoint);
  assert.equal((await activateRebuild(db, 'g2')).state, 'ACTIVE');
  const failRef = db.doc(`orders/ord_${token}_missing`);
  await failRef.set(base(failRef.id));
  await failRef.collection('items').doc('1').set({ ...line, variantId: `var_missing_${token}` });
  await assert.rejects(mutate(db, customer, { ...input, orderId: failRef.id,
    operationId: `op_${token}_missing` }));
  assert.equal((await failRef.get()).get('status'), 'CONFIRMED');
  assert.equal((await failRef.collection('events').get()).size, 0);

  const returnedRef = db.doc(`orders/ord_${token}_return`);
  const deliveredAt = Timestamp.fromMillis(Date.now() - 86_400_000);
  const shipment = { schemaVersion: 1, simulated: true,
    reference: 'SIM-1234567890ABCDEF', status: 'DELIVERED',
    dispatchedAt: Timestamp.fromMillis(Date.now() - 2 * 86_400_000), deliveredAt };
  const eventTypes = ['PACKED', 'SHIPPED', 'IN_TRANSIT',
    'OUT_FOR_DELIVERY', 'DELIVERED'];
  await returnedRef.set({ ...base(returnedRef.id, 'DELIVERED'), revision: 5,
    lastEventId: `evt_${'5'.repeat(32)}`, lifecycleUpdatedAt: deliveredAt,
    deliveredAt, shipment });
  await returnedRef.collection('items').doc('1').set(line);
  for (let i = 0; i < eventTypes.length; i += 1) {
    await returnedRef.collection('events').doc(`evt_${String(i + 1).repeat(32)}`).set({
      schemaVersion: 1, orderId: returnedRef.id, sequence: i + 1,
      type: eventTypes[i], summaryCode: `ORDER_${eventTypes[i]}`, occurredAt: deliveredAt });
  }
  const asked = await mutate(db, customer, { orderId: returnedRef.id,
    action: 'REQUEST_RETURN', expectedRevision: 5,
    operationId: `op_${token}_request`, reasonCode: 'DAMAGED' });
  assert.equal(asked.returnState, 'REQUESTED');
  assert.equal((await inventory.get()).get('onHand'), 9);
  const approvalInput = { orderId: returnedRef.id,
    action: 'APPROVE_RETURN', expectedRevision: 6,
    operationId: `op_${token}_approve` };
  const approvedEnvelope = await call('resolveAdminOrder', adminIdentity, approvalInput);
  assert.equal(approvedEnvelope.result?.result?.returnState, 'APPROVED',
    JSON.stringify(approvedEnvelope));
  const approved = approvedEnvelope.result.result;
  assert.equal(approved.returnState, 'APPROVED');
  assert.deepEqual((await call('reconcileAdminOrderResolution', adminIdentity,
    { operationId: approvalInput.operationId })).result?.result,
  { state: 'COMMITTED', result: approved });
  const received = await mutate(db, admin, { orderId: returnedRef.id,
    action: 'CONFIRM_RETURN', disposition: 'NON_RESTOCKABLE', expectedRevision: 7,
    operationId: `op_${token}_receive` });
  assert.equal(received.returnState, 'RECEIVED');
  assert.equal((await inventory.get()).get('onHand'), 9);
  assert.equal((await returnedRef.get()).get('simulatedRefund.status'),
    'UNAVAILABLE_COLLECTION_UNVERIFIED');
  assert.equal((await returnedRef.get()).get('simulatedRefund.processedMinor'), 0);
  console.log('C7.5 guarded resolution and cancellation metric emulator integration passed.');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
