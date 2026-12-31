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
const { cancellationId, receiptId, cancellation } =
  require('../dashboard/order-metrics/metric-policy');
const { readRegistration, writeRegistration } =
  require('../dashboard/order-metrics/metric-registration');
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
  const historicalRef = db.doc(`orders/ord_${token}_historical_cancel`);
  const historicalEvent = `evt_${'a'.repeat(32)}`;
  const historicalCancelledAt = Timestamp.now();
  await historicalRef.set({ ...base(historicalRef.id, 'CANCELLED'), revision: 1,
    lastEventId: historicalEvent, lifecycleUpdatedAt: historicalCancelledAt,
    cancelledAt: historicalCancelledAt });
  await historicalRef.collection('items').doc('1').set(line);
  await historicalRef.collection('events').doc(historicalEvent).set({ schemaVersion: 1,
    orderId: historicalRef.id, sequence: 1, type: 'CANCELLED',
    summaryCode: 'ORDER_CANCELLED', occurredAt: historicalCancelledAt });
  const duringRef = db.doc(`orders/ord_${token}_during_scan`);
  await db.runTransaction(async (tx) => {
    const registration = await readRegistration(tx, db, duringRef.id);
    tx.create(duringRef, base(duringRef.id));
    tx.create(duringRef.collection('items').doc('1'), line);
    writeRegistration(tx, registration, { orderId: duringRef.id, placedAt,
      totalMinor: 1000, currency: 'INR', sourceSchemaVersion: 1 });
  });
  const duringResult = await mutate(db, customer, { ...input,
    orderId: duringRef.id, operationId: `op_${token}_during` });
  assert.equal(duringResult.status, 'CANCELLED');
  assert.equal((await finishScan(db, 'g2', true)).state, 'ACTIVE');
  const historicalPlacement = await db.doc(`orderMetricContributions/${historicalRef.id}`).get();
  assert.equal(historicalPlacement.get('cancelled'), true);
  assert.equal((await db.doc(`orderMetricContributions/${cancellationId(historicalRef.id)}`)
    .get()).exists, false);
  const duringPlacement = await db.doc(`orderMetricContributions/${duringRef.id}`).get();
  assert.equal(duringPlacement.get('cancelled'), false);
  await assert.rejects(activateRebuild(db, 'g2'), /CANDIDATE_NOT_CERTIFIED/);
  assert.equal(await processOne(db, 'g2', cancelRef.id), 'APPLIED');
  assert.equal(await processOne(db, 'g2', deltaId), 'APPLIED');
  assert.equal(await processOne(db, 'g2', historicalRef.id), 'APPLIED');
  assert.equal(await processOne(db, 'g2', duringRef.id), 'APPLIED');
  assert.equal(await processOne(db, 'g2', cancellationId(duringRef.id)), 'APPLIED');
  for (const lane of new Set([placement.get('lane'), historicalPlacement.get('lane'),
    duringPlacement.get('lane')])) await advanceLane(db, 'g2', lane);
  const candidate = await certify(db, { generation: 'g2' });
  assert.equal(candidate.state, 'VERIFIED_COMPLETE');
  const candidateCertificate = await db.doc(`orderMetricCertificates/${candidate.id}`).get();
  assert.equal(candidateCertificate.get('totals.placedCount'), 3);
  assert.equal(candidateCertificate.get('totals.cancelledCount'), 3);
  checkpoint = reconciliation.fresh('g2');
  while (checkpoint.phase !== 'DONE') checkpoint = await reconciliation.step(db, checkpoint);
  assert.deepEqual(checkpoint.issues, {});
  await reconciliation.verify(db, checkpoint);
  assert.equal((await activateRebuild(db, 'g2')).state, 'ACTIVE');
  const unregisteredRef = db.doc(`orders/ord_${token}_unregistered`);
  await unregisteredRef.set(base(unregisteredRef.id));
  await unregisteredRef.collection('items').doc('1').set(line);
  await assert.rejects(mutate(db, customer, { ...input, orderId: unregisteredRef.id,
    operationId: `op_${token}_no_contribution` }), /MISSING_PLACEMENT_CONTRIBUTION/);
  assert.equal((await unregisteredRef.get()).get('status'), 'CONFIRMED');
  assert.equal((await unregisteredRef.collection('events').get()).size, 0);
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
  async function seedDelivered(ref) {
    await ref.set({ ...base(ref.id, 'DELIVERED'), revision: 5,
      lastEventId: `evt_${'5'.repeat(32)}`, lifecycleUpdatedAt: deliveredAt,
      deliveredAt, shipment });
    await ref.collection('items').doc('1').set(line);
    for (let i = 0; i < eventTypes.length; i += 1) {
      await ref.collection('events').doc(`evt_${String(i + 1).repeat(32)}`).set({
        schemaVersion: 1, orderId: ref.id, sequence: i + 1,
        type: eventTypes[i], summaryCode: `ORDER_${eventTypes[i]}`, occurredAt: deliveredAt });
    }
  }
  await seedDelivered(returnedRef);
  const beforeReturnStock = (await inventory.get()).get('onHand');
  const asked = await mutate(db, customer, { orderId: returnedRef.id,
    action: 'REQUEST_RETURN', expectedRevision: 5,
    operationId: `op_${token}_request`, reasonCode: 'DAMAGED' });
  assert.equal(asked.returnState, 'REQUESTED');
  assert.equal((await inventory.get()).get('onHand'), beforeReturnStock);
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
  assert.equal((await inventory.get()).get('onHand'), beforeReturnStock);
  assert.equal((await returnedRef.get()).get('simulatedRefund.status'),
    'UNAVAILABLE_COLLECTION_UNVERIFIED');
  assert.equal((await returnedRef.get()).get('simulatedRefund.processedMinor'), 0);
  const restockRef = db.doc(`orders/ord_${token}_restock`);
  await seedDelivered(restockRef);
  await mutate(db, customer, { orderId: restockRef.id, action: 'REQUEST_RETURN',
    expectedRevision: 5, operationId: `op_${token}_restock_request`, reasonCode: 'WRONG_ITEM' });
  await mutate(db, admin, { orderId: restockRef.id, action: 'APPROVE_RETURN',
    expectedRevision: 6, operationId: `op_${token}_restock_approve` });
  const stockBeforeReceipt = (await inventory.get()).get('onHand');
  const receiptInput = { orderId: restockRef.id, action: 'CONFIRM_RETURN',
    disposition: 'RESTOCKABLE', expectedRevision: 7,
    operationId: `op_${token}_restock_receipt` };
  const restocked = await mutate(db, admin, receiptInput);
  assert.equal(restocked.returnState, 'RECEIVED');
  assert.equal((await inventory.get()).get('onHand'), stockBeforeReceipt + 1);
  assert.deepEqual(await mutate(db, admin, receiptInput), restocked);
  assert.equal((await inventory.get()).get('onHand'), stockBeforeReceipt + 1);
  assert.equal((await restockRef.get()).get('returnRestocked'), true);
  const rejectedRef = db.doc(`orders/ord_${token}_rejected`);
  await seedDelivered(rejectedRef);
  await mutate(db, customer, { orderId: rejectedRef.id, action: 'REQUEST_RETURN',
    expectedRevision: 5, operationId: `op_${token}_reject_request`, reasonCode: 'DAMAGED' });
  const rejected = await mutate(db, admin, { orderId: rejectedRef.id,
    action: 'REJECT_RETURN', expectedRevision: 6,
    operationId: `op_${token}_reject_decision`, reasonCode: 'INELIGIBLE' });
  assert.equal(rejected.returnState, 'REJECTED');
  await assert.rejects(mutate(db, customer, { orderId: rejectedRef.id,
    action: 'REQUEST_RETURN', expectedRevision: 7,
    operationId: `op_${token}_reject_again`, reasonCode: 'OTHER' }),
  { code: 'failed-precondition' });
  assert.equal((await inventory.get()).get('onHand'), stockBeforeReceipt + 1);
  const deltaRef = db.doc(`orderMetricContributions/${deltaId}`);
  await deltaRef.delete();
  let negative = reconciliation.fresh('g2');
  while (negative.phase !== 'DONE') negative = await reconciliation.step(db, negative);
  assert.ok(negative.issues.MISSING_OR_CONFLICTING_CANCELLATION > 0);
  await assert.rejects(reconciliation.verify(db, negative), /RECONCILIATION_INCOMPLETE/);
  await deltaRef.set(delta.data());
  const historyLane = historicalPlacement.get('lane');
  const historyIssuedRef = db.doc(`orderMetricIssued/${historyLane}`);
  const historySequence = (await historyIssuedRef.get()).get('issued') + 1;
  await db.doc(`orderMetricContributions/${cancellationId(historicalRef.id)}`).set(
    cancellation({ orderId: historicalRef.id,
      placementDigest: historicalPlacement.get('digest'), placedAt,
      cancelledAt: historicalCancelledAt, totalMinor: 1000, currency: 'INR',
      lane: historyLane, sequence: historySequence }));
  await historyIssuedRef.update({ issued: historySequence });
  negative = reconciliation.fresh('g2');
  while (negative.phase !== 'DONE') negative = await reconciliation.step(db, negative);
  assert.ok(negative.issues.DUPLICATE_CANCELLATION > 0);
  await assert.rejects(reconciliation.verify(db, negative), /RECONCILIATION_INCOMPLETE/);
  console.log('C7.5 guarded resolution and cancellation metric emulator integration passed.');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
