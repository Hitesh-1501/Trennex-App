'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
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
    if (['admin', 'wrong-scope'].includes(name))
      await auth.setCustomUserClaims(user.uid, { trennexRole: 'admin' });
    const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
      + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-trennex', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'test-password-123', returnSecureToken: true }),
    });
    assert.ok(response.ok);
    return { uid: user.uid, token: (await response.json()).idToken,
      email, password: 'test-password-123' };
  }
  const buyer = await identity('buyer'); const other = await identity('other');
  const admin = await identity('admin');
  const wrongScope = await identity('wrong-scope');
  await db.doc(`adminRoleGrants/${admin.uid}`).set({ targetUid: admin.uid,
    active: true, operationState: 'SUCCEEDED', version: 1, scopes: ['reviews'] });
  await db.doc(`adminRoleGrants/${wrongScope.uid}`).set({ targetUid: wrongScope.uid,
    active: true, operationState: 'SUCCEEDED', version: 1, scopes: ['orders'] });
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
    sku: 'SKU-1', name: 'Saree', variantName: null, quantity: 2, unitPriceMinor: 500,
    unitMrpMinor: 600, discountMinor: 200, lineTotalMinor: 1000,
    reviewStatus: 'NOT_ELIGIBLE', returnPolicy: '7-day return' });
  for (const [index, step] of STEPS.entries()) {
    await orderRef.collection('events').doc(eventIds[index]).set({ schemaVersion: 1,
      orderId, sequence: index + 1, type: step[2], summaryCode: step[3],
      occurredAt: deliveredAt });
  }
  const target = { orderId, itemId: '1' };
  assert.equal((await call('getCustomerReviewEligibility', buyer, target)).result?.result?.eligible, true);
  const batch = await call('getCustomerOrderReviewEligibility', buyer, { orderId });
  assert.deepEqual(batch.result?.result?.items.map((item) => item.itemId), ['1']);
  assert.equal(batch.result.result.items[0].eligible, true);
  assert.deepEqual((await call('getCustomerOrderReviewEligibility', other,
    { orderId })).result?.result, { items: [], reason: 'NOT_ELIGIBLE' });
  assert.equal((await call('getCustomerOrderReviewEligibility', buyer,
    { orderId, uid: other.uid })).error?.status, 'INVALID_ARGUMENT');
  assert.equal((await call('getCustomerReviewEligibility', other, target)).result?.result?.eligible, false);
  assert.equal((await call('getCustomerPurchasedItemReview', other, target)).error?.status, 'NOT_FOUND');
  const input = { ...target, operationId: `op_${suffix}_review`, rating: 5,
    title: 'Great', text: 'Nice product' };
  assert.equal((await call('submitCustomerReview', buyer,
    { ...input, verifiedPurchase: true })).error?.status, 'INVALID_ARGUMENT');
  const submitted = await call('submitCustomerReview', buyer, input);
  const result = submitted.result?.result;
  const reviewedBatch = await call('getCustomerOrderReviewEligibility', buyer, { orderId });
  assert.equal(reviewedBatch.result?.result?.items[0]?.reason, 'ALREADY_REVIEWED');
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
  for (const size of [1, 10, 25, 50]) {
    const ref = db.doc(`orders/ord_${suffix}_batch_${size}`);
    const write = db.batch();
    write.set(ref, { ...original, orderNumber: `TNX-${suffix.toUpperCase()}-${size}`,
      itemCount: size, subtotalMinor: size * 500, discountMinor: size * 100,
      totalMinor: size * 500 });
    for (let index = 0; index < size; index += 1) {
      write.set(ref.collection('items').doc(String(index + 1)), { ...purchased,
        sku: `SKU-${index + 1}`, quantity: 1, discountMinor: 100, lineTotalMinor: 500 });
    }
    for (const [index, step] of STEPS.entries()) {
      write.set(ref.collection('events').doc(eventIds[index]), { schemaVersion: 1,
        orderId: ref.id, sequence: index + 1, type: step[2], summaryCode: step[3],
        occurredAt: deliveredAt });
    }
    await write.commit();
    const beforeStart = performance.now();
    const singles = [];
    for (let index = 0; index < size; index += 1) {
      const response = await call('getCustomerReviewEligibility', buyer,
        { orderId: ref.id, itemId: String(index + 1) });
      assert.equal(response.result?.result?.eligible, true, JSON.stringify(response));
      singles.push(response);
    }
    const beforeMs = Math.round(performance.now() - beforeStart);
    const afterStart = performance.now();
    const after = await call('getCustomerOrderReviewEligibility', buyer, { orderId: ref.id });
    const afterMs = Math.round(performance.now() - afterStart);
    assert.equal(after.result?.result?.items.length, size, JSON.stringify(after));
    assert.equal(new Set(after.result.result.items.map((item) => item.itemId)).size, size);
    console.log(`C7.8 review batch emulator ${JSON.stringify({ size,
      beforeCalls: size, afterCalls: 1, beforeMs, afterMs,
      beforeResponseBytes: Buffer.byteLength(JSON.stringify(singles)),
      afterResponseBytes: Buffer.byteLength(JSON.stringify(after)),
      estimatedBeforeDocumentReads: size * (size + 7),
      estimatedAfterDocumentReads: 2 * size + 6 })}`);
  }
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
  await db.doc(`products/${productId}`).set({ status: 'ACTIVE',
    ratingAverage: 4.6, ratingCount: 268, reviewCount: 0 });
  const list = await call('listAdminReviews', admin, { status: 'PENDING', limit: 25 });
  assert.ok(list.result?.result?.reviews.some((value) => value.reviewId === result.reviewId),
    JSON.stringify(list));
  assert.equal((await call('listAdminReviews', wrongScope,
    { status: 'PENDING', limit: 25 })).error?.status, 'PERMISSION_DENIED');
  const detail = await call('getAdminReview', admin, { reviewId: result.reviewId });
  assert.deepEqual(detail.result?.result?.allowedActions,
    ['APPROVE_REVIEW', 'REJECT_REVIEW']);
  const approval = { reviewId: result.reviewId, action: 'APPROVE_REVIEW',
    reasonCode: 'MEETS_POLICY', expectedRevision: 1,
    operationId: `op_${suffix}_approval` };
  const approved = await call('moderateAdminReview', admin, approval);
  assert.equal(approved.result?.result?.moderationStatus, 'APPROVED', JSON.stringify(approved));
  assert.deepEqual((await call('moderateAdminReview', admin, approval)).result?.result,
    approved.result.result);
  assert.equal((await db.doc(`products/${productId}/reviews/${result.reviewId}`).get()).get('status'),
    'PUBLISHED');
  const publicFields = (await db.doc(`products/${productId}/reviews/${result.reviewId}`).get()).data();
  for (const privateField of ['actorUid', 'orderId', 'itemId', 'moderatedBy',
    'operationId', 'deliveryAddress']) assert.equal(privateField in publicFields, false);
  assert.equal((await db.doc(`adminAuditLogs/${approval.operationId}`).get()).get('feature'),
    'REVIEW_MODERATION');
  assert.deepEqual((await db.doc(`products/${productId}`).get()).get('verifiedReviewRating'),
    { schemaVersion: 1, sum: 5, count: 1, average: 5 });
  assert.equal((await call('moderateAdminReview', admin,
    { ...approval, operationId: `op_${suffix}_stale` })).error?.status, 'ABORTED');
  await db.doc(`adminAuditLogs/op_${suffix}_collision`).set({ feature: 'ORDER' });
  assert.ok((await call('moderateAdminReview', admin,
    { ...approval, operationId: `op_${suffix}_collision` })).error);
  assert.equal((await call('reconcileAdminReviewOperation', admin,
    { operationId: approval.operationId })).result?.result?.outcome, 'COMMITTED');
  const hiding = { reviewId: result.reviewId, action: 'HIDE_REVIEW',
    reasonCode: 'POLICY_VIOLATION', expectedRevision: 2,
    operationId: `op_${suffix}_hiding` };
  await db.doc(`products/${productId}/reviews/${result.reviewId}`).update({ rating: 4 });
  assert.equal((await call('moderateAdminReview', admin, hiding)).error?.status,
    'FAILED_PRECONDITION');
  assert.equal((await db.doc(`trustedCustomerReviews/${result.reviewId}`).get()).get('revision'), 2);
  assert.equal((await db.doc(`adminReviewOperations/${hiding.operationId}`).get()).exists, false);
  await db.doc(`products/${productId}/reviews/${result.reviewId}`).update({ rating: 5 });
  const hidden = await call('moderateAdminReview', admin, hiding);
  assert.equal(hidden.result?.result?.moderationStatus, 'HIDDEN', JSON.stringify(hidden));
  assert.equal((await db.doc(`products/${productId}/reviews/${result.reviewId}`).get()).exists, false);
  assert.deepEqual((await db.doc(`products/${productId}`).get()).get('verifiedReviewRating'),
    { schemaVersion: 1, sum: 0, count: 0, average: 0 });
  const pendingReturn = await caseOrder('pending_return', {}, []);
  const pendingReview = await call('submitCustomerReview', buyer,
    { ...input, orderId: pendingReturn.id, operationId: `op_${suffix}_pending_return` });
  const pendingId = pendingReview.result?.result?.reviewId;
  assert.ok(pendingId, JSON.stringify(pendingReview));
  assert.equal((await call('resolveCustomerOrder', buyer, {
    orderId: pendingReturn.id, action: 'REQUEST_RETURN', reasonCode: 'OTHER',
    expectedRevision: 5, operationId: `op_${suffix}_pending_return_action` })).result?.result?.returnState,
  'REQUESTED');
  assert.equal((await call('moderateAdminReview', admin, { ...approval,
    reviewId: pendingId, operationId: `op_${suffix}_pending_approve` })).error?.status,
  'FAILED_PRECONDITION');
  assert.equal((await db.doc(`trustedCustomerReviews/${pendingId}`).get()).get('moderationStatus'),
    'PENDING');
  const later = await caseOrder('later', {}, []);
  const laterReview = await call('submitCustomerReview', buyer,
    { ...input, orderId: later.id, operationId: `op_${suffix}_later` });
  const laterId = laterReview.result?.result?.reviewId;
  assert.ok(laterId, JSON.stringify(laterReview));
  const laterApproval = await call('moderateAdminReview', admin, {
    ...approval, reviewId: laterId, operationId: `op_${suffix}_later_approve` });
  assert.equal(laterApproval.result?.result?.moderationStatus, 'APPROVED', JSON.stringify(laterApproval));
  const returned = await call('resolveCustomerOrder', buyer, {
    orderId: later.id, action: 'REQUEST_RETURN', reasonCode: 'OTHER',
    expectedRevision: 5, operationId: `op_${suffix}_return` });
  assert.equal(returned.result?.result?.returnState, 'REQUESTED', JSON.stringify(returned));
  assert.equal((await db.doc(`trustedCustomerReviews/${laterId}`).get()).get('moderationStatus'),
    'HIDDEN');
  assert.equal((await db.doc(`products/${productId}/reviews/${laterId}`).get()).exists, false);
  assert.deepEqual((await db.doc(`products/${productId}`).get()).get('verifiedReviewRating'),
    { schemaVersion: 1, sum: 0, count: 0, average: 0 });
  const approvalReturnOrder = await caseOrder('approval_return_race', {}, []);
  const approvalReturnSubmission = await call('submitCustomerReview', buyer, {
    ...input, orderId: approvalReturnOrder.id,
    operationId: `op_${suffix}_approval_return_submit` });
  const approvalReturnId = approvalReturnSubmission.result?.result?.reviewId;
  assert.ok(approvalReturnId, JSON.stringify(approvalReturnSubmission));
  const approvalAndReturn = await Promise.all([
    call('moderateAdminReview', admin, { ...approval, reviewId: approvalReturnId,
      operationId: `op_${suffix}_approval_return_approve` }),
    call('resolveCustomerOrder', buyer, { orderId: approvalReturnOrder.id,
      action: 'REQUEST_RETURN', reasonCode: 'OTHER', expectedRevision: 5,
      operationId: `op_${suffix}_approval_return_request` }),
  ]);
  assert.equal(approvalAndReturn[1].result?.result?.returnState,
    'REQUESTED', JSON.stringify(approvalAndReturn[1]));
  assert.ok(['PENDING', 'HIDDEN'].includes((await db.doc(`trustedCustomerReviews/${approvalReturnId}`)
    .get()).get('moderationStatus')));
  assert.equal((await db.doc(`products/${productId}/reviews/${approvalReturnId}`).get()).exists,
    false);
  assert.deepEqual((await db.doc(`products/${productId}`).get()).get('verifiedReviewRating'),
    { schemaVersion: 1, sum: 0, count: 0, average: 0 });
  const moderationRaceOrder = await caseOrder('moderation_race', {}, []);
  const moderationRaceReview = await call('submitCustomerReview', buyer, {
    ...input, orderId: moderationRaceOrder.id, operationId: `op_${suffix}_moderation_race_submit` });
  const moderationRaceId = moderationRaceReview.result?.result?.reviewId;
  assert.ok(moderationRaceId, JSON.stringify(moderationRaceReview));
  const moderationRace = await Promise.all([
    call('moderateAdminReview', admin, { ...approval, reviewId: moderationRaceId,
      operationId: `op_${suffix}_moderation_race_approve` }),
    call('moderateAdminReview', admin, { ...approval, reviewId: moderationRaceId,
      action: 'REJECT_REVIEW', reasonCode: 'IRRELEVANT',
      operationId: `op_${suffix}_moderation_race_reject` }),
  ]);
  assert.equal(moderationRace.filter((entry) => entry.result?.result?.revision === 2).length, 1);
  assert.equal(moderationRace.filter((entry) => entry.error).length, 1);
  const raceState = (await db.doc(`trustedCustomerReviews/${moderationRaceId}`).get())
    .get('moderationStatus');
  assert.ok(['APPROVED', 'REJECTED'].includes(raceState));
  if (raceState === 'APPROVED') {
    const cleanup = await call('moderateAdminReview', admin, { ...hiding,
      reviewId: moderationRaceId, operationId: `op_${suffix}_moderation_race_hide` });
    assert.equal(cleanup.result?.result?.moderationStatus, 'HIDDEN', JSON.stringify(cleanup));
  }
  const duplicateOrder = await caseOrder('duplicate_moderation', {}, []);
  const duplicateReview = await call('submitCustomerReview', buyer, {
    ...input, orderId: duplicateOrder.id, operationId: `op_${suffix}_duplicate_submit` });
  const duplicateId = duplicateReview.result?.result?.reviewId;
  assert.ok(duplicateId, JSON.stringify(duplicateReview));
  const duplicateAction = { ...approval, reviewId: duplicateId,
    operationId: `op_${suffix}_duplicate_approval` };
  const duplicateResults = await Promise.all([0, 1].map(() =>
    call('moderateAdminReview', admin, duplicateAction)));
  assert.equal(duplicateResults.filter((entry) =>
    entry.result?.result?.moderationStatus === 'APPROVED').length, 2);
  assert.deepEqual((await db.doc(`products/${productId}`).get()).get('verifiedReviewRating'),
    { schemaVersion: 1, sum: 5, count: 1, average: 5 });
  const concurrentHide = await Promise.all([0, 1].map((index) =>
    call('moderateAdminReview', admin, { ...hiding, reviewId: duplicateId,
      operationId: `op_${suffix}_concurrent_hide_${index}` })));
  assert.equal(concurrentHide.filter((entry) =>
    entry.result?.result?.moderationStatus === 'HIDDEN').length, 1);
  assert.deepEqual((await db.doc(`products/${productId}`).get()).get('verifiedReviewRating'),
    { schemaVersion: 1, sum: 0, count: 0, average: 0 });
  const web = path.resolve(__dirname, '..', '..', '..', '..', '..', 'web projects', 'TrenNex-Admin');
  const vitest = path.join(web, 'node_modules', 'vitest', 'vitest.mjs');
  const webRun = spawnSync(process.execPath, [vitest, 'run',
    'src/features/reviews/tests/reviews-web-emulator.test.ts', '--reporter=dot'], {
    cwd: web, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, TRENNEX_REVIEW_WEB_EMULATOR_TEST: '1',
      TRENNEX_REVIEW_TEST_EMAIL: admin.email,
      TRENNEX_REVIEW_TEST_PASSWORD: admin.password,
      TRENNEX_REVIEW_TEST_ID: pendingId },
  });
  assert.equal(webRun.status, 0, `${webRun.stdout}\n${webRun.stderr}`);
  const poisonedOrder = await caseOrder('poisoned_rating', {}, []);
  const poisonedReview = await call('submitCustomerReview', buyer, {
    ...input, orderId: poisonedOrder.id, operationId: `op_${suffix}_poison_submit` });
  const poisonedId = poisonedReview.result?.result?.reviewId;
  assert.ok(poisonedId, JSON.stringify(poisonedReview));
  await db.doc(`products/${productId}`).update({ verifiedReviewRating: {
    schemaVersion: 1, sum: 1, count: 0, average: 0 } });
  const poisonedAction = { ...approval, reviewId: poisonedId,
    operationId: `op_${suffix}_poison_approve` };
  assert.equal((await call('moderateAdminReview', admin, poisonedAction)).error?.status,
    'FAILED_PRECONDITION');
  assert.equal((await db.doc(`trustedCustomerReviews/${poisonedId}`).get()).get('revision'), 1);
  assert.equal((await db.doc(`products/${productId}/reviews/${poisonedId}`).get()).exists, false);
  assert.equal((await db.doc(`verifiedReviewContributions/${poisonedId}`).get()).exists, false);
  assert.equal((await db.doc(`adminReviewOperations/${poisonedAction.operationId}`).get()).exists, false);
  await db.doc(`products/${productId}`).update({ verifiedReviewRating: {
    schemaVersion: 1, sum: 0, count: 0, average: 0 } });
  await auth.updateUser(admin.uid, { disabled: true });
  assert.equal((await call('listAdminReviews', admin, { limit: 25 })).error?.status,
    'UNAUTHENTICATED');
  await auth.updateUser(admin.uid, { disabled: false });
  await db.doc(`adminRoleGrants/${admin.uid}`).update({ active: false });
  assert.equal((await call('listAdminReviews', admin, { limit: 25 })).error?.status,
    'PERMISSION_DENIED');
  console.log('C7.7 review and Web SDK integration passed on demo-trennex.');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
