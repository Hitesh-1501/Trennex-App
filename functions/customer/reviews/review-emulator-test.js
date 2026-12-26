'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { STEPS } = require('../../admin/orders/order-lifecycle');
const { reviewId } = require('./review-service');

async function main() {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST);
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore(); const auth = getAuth();
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  async function identity(name) {
    const email = `review-${name}-${suffix}@example.test`;
    const user = await auth.createUser({ email, password: 'test-password-123' });
    const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
      + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-trennex', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'test-password-123', returnSecureToken: true }),
    });
    assert.ok(response.ok);
    return { uid: user.uid, token: (await response.json()).idToken };
  }
  const buyer = await identity('buyer'); const other = await identity('other');
  const host = process.env.TRENNEX_FUNCTIONS_EMULATOR_HOST || '127.0.0.1:5001';
  async function call(name, actor, data) {
    const response = await fetch(`http://${host}/demo-trennex/asia-south1/${name}`, {
      method: 'POST', headers: { 'content-type': 'application/json',
        authorization: `Bearer ${actor.token}` }, body: JSON.stringify({ data }),
    });
    return response.json();
  }
  const orderId = `ord_${suffix}`; const productId = `prd_${suffix}`;
  const variantId = `var_${suffix}`;
  const orderRef = db.doc(`orders/${orderId}`);
  const deliveredAt = Timestamp.now();
  const eventIds = STEPS.map((_, index) => `evt_${String(index + 1).repeat(32)}`);
  await orderRef.set({ schemaVersion: 1, orderNumber: `TNX-${suffix.toUpperCase()}`,
    userId: buyer.uid, status: 'DELIVERED', currency: 'INR', subtotalMinor: 1000,
    discountMinor: 200, shippingMinor: 0, taxMinor: 0, totalMinor: 1000,
    payment: { method: 'COD' }, itemCount: 2, placedAt: Timestamp.now(),
    updatedAt: deliveredAt, lifecycleUpdatedAt: deliveredAt, deliveredAt,
    lastEventId: eventIds.at(-1), revision: 5,
    shipment: { schemaVersion: 1, simulated: true, reference: 'SIM-1234567890ABCDEF',
      status: 'DELIVERED', dispatchedAt: deliveredAt, deliveredAt },
    shippingAddress: { address: 'Private street' }, recipient: { name: 'Private buyer' } });
  await orderRef.collection('items').doc('1').set({ productId, variantId,
    sku: 'SKU-1', name: 'Saree', quantity: 2, unitPriceMinor: 500,
    unitMrpMinor: 600, discountMinor: 200, lineTotalMinor: 1000,
    reviewStatus: 'NOT_ELIGIBLE' });
  for (const [index, step] of STEPS.entries()) {
    await orderRef.collection('events').doc(eventIds[index]).set({ schemaVersion: 1,
      orderId, sequence: index + 1, type: step[2], summaryCode: step[3],
      occurredAt: deliveredAt });
  }
  const target = { orderId, itemId: '1' };
  assert.equal((await call('getCustomerReviewEligibility', buyer, target)).result?.result?.eligible, true);
  assert.equal((await call('getCustomerReviewEligibility', other, target)).result?.result?.eligible, false);
  assert.equal((await call('getCustomerPurchasedItemReview', other, target)).error?.status, 'NOT_FOUND');
  const input = { ...target, operationId: `op_${suffix}_review`, rating: 5,
    title: 'Great', text: 'Nice product' };
  assert.equal((await call('submitCustomerReview', buyer,
    { ...input, verifiedPurchase: true })).error?.status, 'INVALID_ARGUMENT');
  const submitted = await call('submitCustomerReview', buyer, input);
  const result = submitted.result?.result;
  assert.equal(result?.moderationStatus, 'PENDING', JSON.stringify(submitted));
  assert.deepEqual((await call('submitCustomerReview', buyer, input)).result?.result, result);
  assert.equal((await call('submitCustomerReview', buyer,
    { ...input, text: 'Changed' })).error?.status, 'ALREADY_EXISTS');
  assert.equal((await call('submitCustomerReview', buyer,
    { ...input, operationId: `op_${suffix}_another` })).error?.status, 'ALREADY_EXISTS');
  assert.equal((await call('getCustomerReviewEligibility', buyer, target)).result?.result?.reason,
    'ALREADY_REVIEWED');
  assert.equal((await call('getCustomerPurchasedItemReview', buyer, target)).result?.result?.review?.text,
    'Nice product');
  assert.deepEqual((await call('reconcileCustomerReviewSubmission', buyer,
    { operationId: input.operationId })).result?.result, { outcome: 'COMMITTED', result });
  assert.equal((await call('reconcileCustomerReviewSubmission', other,
    { operationId: input.operationId })).error?.status, 'PERMISSION_DENIED');
  assert.equal((await call('reconcileCustomerReviewSubmission', buyer,
    { operationId: `op_${suffix}_missing` })).result?.result?.outcome, 'UNCONFIRMED');
  const original = (await orderRef.get()).data();
  const purchased = (await orderRef.collection('items').doc('1').get()).data();
  async function caseOrder(label, change, extraEvents = []) {
    const ref = db.doc(`orders/ord_${suffix}_${label}`);
    const next = { ...original, ...change };
    await ref.set(next);
    await ref.collection('items').doc('1').set(purchased);
    const count = next.revision ?? 0;
    for (let index = 0; index < count; index += 1) {
      const event = index < STEPS.length
        ? { type: STEPS[index][2], summaryCode: STEPS[index][3] }
        : extraEvents[index - STEPS.length];
      const eventId = index < eventIds.length ? eventIds[index]
        : `evt_${String(index + 1).repeat(32)}`;
      await ref.collection('events').doc(eventId).set({ schemaVersion: 1,
        orderId: ref.id, sequence: index + 1, ...event, occurredAt: deliveredAt });
    }
    return ref;
  }
  const undelivered = await caseOrder('undelivered', { status: 'CONFIRMED',
    revision: 0, lastEventId: null, lifecycleUpdatedAt: null, deliveredAt: null,
    shipment: null });
  assert.equal((await call('getCustomerReviewEligibility', buyer,
    { orderId: undelivered.id, itemId: '1' })).result?.result?.eligible, false);
  const deniedOperation = `op_${suffix}_denied`;
  assert.equal((await call('submitCustomerReview', buyer, { ...input,
    orderId: undelivered.id, operationId: deniedOperation })).error?.status,
  'FAILED_PRECONDITION');
  assert.equal((await db.doc(`customerReviewOperations/${deniedOperation}`).get()).exists, false);
  assert.equal((await db.doc(`trustedCustomerReviews/${reviewId(buyer.uid, undelivered.id, '1')}`).get()).exists, false);
  const requested = await caseOrder('requested', { returnState: 'REQUESTED',
    revision: 6, lastEventId: `evt_${'6'.repeat(32)}` },
  [{ type: 'RETURN_REQUESTED', summaryCode: 'ORDER_RETURN_REQUESTED' }]);
  assert.equal((await call('getCustomerReviewEligibility', buyer,
    { orderId: requested.id, itemId: '1' })).result?.result?.eligible, false);
  const received = await caseOrder('received', { returnState: 'RECEIVED',
    revision: 8, lastEventId: `evt_${'8'.repeat(32)}` }, [
    { type: 'RETURN_REQUESTED', summaryCode: 'ORDER_RETURN_REQUESTED' },
    { type: 'RETURN_APPROVED', summaryCode: 'ORDER_RETURN_APPROVED' },
    { type: 'RETURN_RECEIVED', summaryCode: 'ORDER_RETURN_RECEIVED' },
  ]);
  assert.equal((await call('getCustomerReviewEligibility', buyer,
    { orderId: received.id, itemId: '1' })).result?.result?.eligible, false);
  const rejected = await caseOrder('rejected', { returnState: 'REJECTED',
    revision: 7, lastEventId: `evt_${'7'.repeat(32)}` }, [
    { type: 'RETURN_REQUESTED', summaryCode: 'ORDER_RETURN_REQUESTED' },
    { type: 'RETURN_REJECTED', summaryCode: 'ORDER_RETURN_REJECTED' },
  ]);
  assert.equal((await call('getCustomerReviewEligibility', buyer,
    { orderId: rejected.id, itemId: '1' })).result?.result?.eligible, true);
  const malformed = await caseOrder('malformed', {}, []);
  await malformed.collection('items').doc('1').update({ variantId: 'not/a/variant' });
  assert.equal((await call('getCustomerReviewEligibility', buyer,
    { orderId: malformed.id, itemId: '1' })).result?.result?.eligible, false);
  const concurrent = await caseOrder('concurrent', {}, []);
  const contenders = await Promise.all([0, 1].map((index) => call('submitCustomerReview', buyer,
    { ...input, orderId: concurrent.id, operationId: `op_${suffix}_race_${index}` })));
  assert.equal(contenders.filter((value) => value.result?.result?.reviewId).length, 1);
  assert.equal(contenders.filter((value) => value.error?.status === 'ALREADY_EXISTS').length, 1);
  assert.equal((await db.doc(`products/${productId}`).get()).exists, false);
  console.log('C7.6 review callable integration passed on demo-trennex.');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
