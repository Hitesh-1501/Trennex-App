import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { bootstrap, closeAdmission, initializeEmptyData, assertEmptyBusiness }
  from './c7-fresh-bootstrap.mjs';
import { transition, exactReplay } from './c7-fresh-release-state.mjs';
import { recordDeployReceipt } from './c7-fresh-deploy-receipt.mjs';
import { recordFreshReady } from './c7-fresh-ready.mjs';
import { openFreshCheckout } from './c7-fresh-open.mjs';
import { seedDemoCatalog } from './c7-fresh-synthetic-fixture.mjs';
const reviewGlobal = createRequire(new URL('../../functions/package.json', import.meta.url))
  ('./admin/reviews/review-global-reconciliation.js');

if (process.env.GCLOUD_PROJECT !== 'demo-trennex'
    || process.env.FIREBASE_PROJECT_ID !== 'demo-trennex'
    || !/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')
    || !/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || '')
    || !/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_STORAGE_EMULATOR_HOST || '')
    || process.env.GOOGLE_APPLICATION_CREDENTIALS)
  throw Error('C7_FRESH_EMULATOR_ONLY');

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { Timestamp } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const { getStorage } = require('firebase-admin/storage');
const sharp = require('sharp');
const { sha256 } = require('./admin/media/media-processing.js');
const { processOne, advanceLane } = require('./admin/dashboard/order-metrics/metric-processor.js');
const { certify } = require('./admin/dashboard/order-metrics/metric-certification.js');
initializeApp({ projectId: 'demo-trennex',
  storageBucket: 'demo-trennex.appspot.com' });
const db = getFirestore();
const auth = getAuth();
const bucket = getStorage().bucket();
const args = { project: 'trennex-c7-staging', releaseSha: 'a'.repeat(40),
  runId: 'fresh_demo_run_01', operationId: 'fresh_begin_01' };
const proof = { digest: 'b'.repeat(64) }; // Synthetic only; live CLI never accepts this input.

async function main() {
  const existing = await db.doc('c7FreshRelease/current').get();
  if (existing.exists) return verifyReplay();
  await assertEmptyBusiness(db);
  for (const path of ['orders/historical', 'orderMetricContributions/unexpected',
    'customerReviews/unexpected', 'publicReviews/unexpected']) {
    const ref = db.doc(path);
    await ref.set({ synthetic: true });
    await assert.rejects(assertEmptyBusiness(db), /BUSINESS_DATA_PRESENT/);
    await ref.delete();
  }
  const competing = await Promise.allSettled([
    bootstrap(db, args, proof),
    bootstrap(db, { ...args, operationId: 'competing_begin_01' }, proof),
  ]);
  assert.equal(competing.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(competing.filter((item) => item.status === 'rejected').length, 1);
  const begun = competing.find((item) => item.status === 'fulfilled').value;
  assert.equal(begun.state, 'BOOTSTRAP_VERIFIED');
  const winningArgs = competing[0].status === 'fulfilled' ? args
    : { ...args, operationId: 'competing_begin_01' };
  assert.equal((await bootstrap(db, winningArgs, proof)).replay, true);
  await assert.rejects(bootstrap(db, { ...args, operationId: 'other_begin_01' }, proof),
    /REPLAY_CONFLICT/);
  const closed = await closeAdmission(db, { ...args, operationId: 'fresh_close_01' });
  assert.equal(closed.state, 'ADMISSION_CLOSED');
  assert.equal((await closeAdmission(db,
    { ...args, operationId: 'fresh_close_01' })).replay, true);
  await assert.rejects(initializeEmptyData(db,
    { ...args, operationId: 'premature_data_01' }), /REPLAY_CONFLICT/);
  await assert.rejects(transition(db, { ...args, operationId: 'invalid_stage_01',
    expectedRevision: 1, nextState: 'DATA_VERIFIED', evidenceDigest: proof.digest }),
  /STATE_CONFLICT/);
  const receiptArgs = { ...args, operationId: 'fresh_deploy_01' };
  assert.equal((await recordDeployReceipt(db, receiptArgs)).state,
    'ARTIFACTS_DEPLOYED');
  assert.equal((await recordDeployReceipt(db, receiptArgs)).replay, true);
  // Synthetic verified artifact stage exists only inside this demo test.
  await transition(db, { ...args, operationId: 'fresh_verify_01',
    expectedRevision: 3, nextState: 'ARTIFACTS_VERIFIED',
    evidenceDigest: proof.digest });
  const initialized = await initializeEmptyData(db,
    { ...args, operationId: 'fresh_data_01' });
  assert.equal(initialized.state, 'DATA_VERIFIED');
  assert.equal((await initializeEmptyData(db,
    { ...args, operationId: 'fresh_data_01' })).replay, true);
  assert.equal((await db.doc('checkoutAdmission/staging').get()).get('state'), 'CLOSED');
  assert.equal((await db.doc('orderMetricGenerations/g1').get()).get('historyComplete'), true);
  assert.equal((await db.doc('orderMetricGenerations/g1').get()).get('reconciliationVerified'), true);
  assert.equal((await db.doc('reviewGlobalReconciliation/current').get()).get('state'),
    'VERIFIED_AS_OF');
  await assert.rejects(exactReplay(db, { ...args, operationId: 'fresh_data_01',
    releaseSha: 'c'.repeat(40), nextState: 'DATA_VERIFIED' }), /REPLAY_CONFLICT/);
  const artifactEvidence = { releaseSha: args.releaseSha, runId: args.runId,
    source: { archiveDigest: 'c'.repeat(64) }, iamDigest: 'd'.repeat(64),
    metadataDigest: 'e'.repeat(64) };
  await assert.rejects(openFreshCheckout(db, { ...args, operationId: 'premature_open_01' },
    async () => artifactEvidence), /REPLAY_CONFLICT/);
  const ready = await recordFreshReady(db, { ...args, operationId: 'fresh_ready_01' },
    artifactEvidence);
  assert.equal(ready.state, 'READY_TO_OPEN');
  await assert.rejects(openFreshCheckout(db, { ...args, operationId: 'fresh_open_01' },
    async () => ({ ...artifactEvidence, releaseSha: 'f'.repeat(40) })), /ARTIFACT_UNVERIFIED/);
  assert.equal((await db.doc('checkoutAdmission/staging').get()).get('state'), 'CLOSED');
  const opened = await openFreshCheckout(db, { ...args, operationId: 'fresh_open_01' },
    async () => artifactEvidence);
  assert.equal(opened.state, 'OPEN');
  assert.equal((await db.doc('checkoutAdmission/staging').get()).get('state'), 'OPEN');
  assert.equal((await openFreshCheckout(db,
    { ...args, operationId: 'fresh_open_01' }, async () => {
      throw Error('COLLECTOR_MUST_NOT_RUN_ON_REPLAY');
    })).replay, true);
  const { admin, customer, productId, variantId } = await seedDemoCatalog(db, auth);
  assert.equal((await seedDemoCatalog(db, auth)).productId, productId);
  await db.doc('brands/c7fresh_brand').update({ name: 'Tampered fixture' });
  await assert.rejects(seedDemoCatalog(db, auth), /Fixture drift/);
  await db.doc('brands/c7fresh_brand').update({ name: 'Synthetic brand' });
  const requestId = 'fresh-checkout-001';
  await db.doc(`users/${customer.uid}/orderRequests/${requestId}`).set({
    schemaVersion: 1, status: 'PENDING',
    items: [{ productId, variantId, quantity: 1 }], itemCount: 1,
    shippingAddress: { address: 'Synthetic local address' },
    recipient: { name: 'Synthetic customer' }, payment: { method: 'COD' },
    createdAt: Timestamp.now(),
  });
  async function token(email) {
    const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
      + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-trennex', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'demo-only-password-123',
        returnSecureToken: true }),
    });
    assert.equal(response.ok, true);
    return (await response.json()).idToken;
  }
  const customerToken = await token('c7fresh-customer@example.test');
  const adminToken = await token('c7fresh-admin@example.test');
  async function call(name, bearer, data) {
    const response = await fetch(`http://127.0.0.1:5001/demo-trennex/asia-south1/${name}`, {
      method: 'POST', headers: { 'content-type': 'application/json',
        authorization: `Bearer ${bearer}` }, body: JSON.stringify({ data }),
    });
    return response.json();
  }
  const checkout = await call('createOrder', customerToken, { requestId });
  assert.ok(checkout.result?.orderId, JSON.stringify(checkout));
  const orderId = checkout.result.orderId;
  const contribution = await db.doc(`orderMetricContributions/${orderId}`).get();
  assert.equal(contribution.exists, true);
  assert.equal(contribution.get('totalMinor'), 1000);
  assert.equal((await db.doc(`inventory/${variantId}`).get()).get('available'), 4);
  assert.equal(await processOne(db, 'g1', orderId), 'APPLIED');
  await advanceLane(db, 'g1', contribution.get('lane'));
  assert.equal((await certify(db, { generation: 'g1' })).state, 'VERIFIED_COMPLETE');
  const dashboard = await call('getAdminDashboard', adminToken, { days: 7 });
  assert.equal(dashboard.result?.sections?.orders?.totalPlacedOrders, 1,
    JSON.stringify(dashboard));
  const cancelRequestId = 'fresh-checkout-cancel-001';
  await db.doc(`users/${customer.uid}/orderRequests/${cancelRequestId}`).set({
    schemaVersion: 1, status: 'PENDING', items: [{ productId, variantId, quantity: 1 }],
    itemCount: 1, shippingAddress: { address: 'Synthetic local address' },
    recipient: { name: 'Synthetic customer' }, payment: { method: 'COD' },
    createdAt: Timestamp.now(),
  });
  const cancelCheckout = await call('createOrder', customerToken,
    { requestId: cancelRequestId });
  const cancelOrderId = cancelCheckout.result?.orderId;
  assert.ok(cancelOrderId, JSON.stringify(cancelCheckout));
  assert.equal((await db.doc(`inventory/${variantId}`).get()).get('available'), 3);
  const cancellation = await call('resolveCustomerOrder', customerToken, {
    orderId: cancelOrderId, action: 'CANCEL_ORDER', reasonCode: 'CHANGED_MIND',
    expectedRevision: 0, operationId: 'fresh-cancel-01',
  });
  assert.equal(cancellation.result?.result?.status, 'CANCELLED', JSON.stringify(cancellation));
  assert.equal((await db.doc(`inventory/${variantId}`).get()).get('available'), 4);
  for (const [index, action] of ['MARK_PACKED', 'MARK_SHIPPED',
    'MARK_IN_TRANSIT', 'MARK_OUT_FOR_DELIVERY', 'MARK_DELIVERED'].entries()) {
    const outcome = await call('transitionAdminOrder', adminToken, { orderId, action,
      expectedRevision: index, operationId: `fresh-ship-${index}` });
    assert.equal(outcome.result?.result?.revision, index + 1, JSON.stringify(outcome));
  }
  assert.equal((await db.doc(`orders/${orderId}`).get()).get('status'), 'DELIVERED');
  const itemId = (await db.doc(`orders/${orderId}`).collection('items').get()).docs[0]?.id;
  assert.ok(itemId);
  const submitted = await call('submitCustomerReview', customerToken, { orderId, itemId,
    operationId: 'fresh-review-01', rating: 5, title: 'Good', text: 'Synthetic review' });
  const reviewId = submitted.result?.result?.reviewId;
  assert.ok(reviewId, JSON.stringify(submitted));
  const approved = await call('moderateAdminReview', adminToken, { reviewId,
    action: 'APPROVE_REVIEW', reasonCode: 'MEETS_POLICY', expectedRevision: 1,
    operationId: 'fresh-approve-review-01' });
  assert.equal(approved.result?.result?.moderationStatus, 'APPROVED', JSON.stringify(approved));
  assert.equal((await db.doc(`products/${productId}/reviews/${reviewId}`).get()).get('status'),
    'PUBLISHED');
  assert.equal((await db.doc(`products/${productId}`).get()).get('verifiedReviewRating.count'), 1);
  const returned = await call('resolveCustomerOrder', customerToken, { orderId,
    action: 'REQUEST_RETURN', reasonCode: 'OTHER', expectedRevision: 5,
    operationId: 'fresh-return-request-01' });
  assert.equal(returned.result?.result?.returnState, 'REQUESTED', JSON.stringify(returned));
  assert.equal((await db.doc(`trustedCustomerReviews/${reviewId}`).get()).get('moderationStatus'),
    'HIDDEN');
  assert.equal((await db.doc(`products/${productId}/reviews/${reviewId}`).get()).exists,
    false);
  await reviewGlobal.start(db, 'fresh_post_return_review_reconcile');
  let globalState;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    globalState = await reviewGlobal.step(db, 'fresh_post_return_review_reconcile');
    if (globalState.state === 'VERIFIED_AS_OF') break;
  }
  assert.equal(globalState?.state, 'VERIFIED_AS_OF');
  const campaign = await call('saveAdminCampaign', adminToken, {
    operationId: '00000000-0000-4000-8000-000000000101', expectedRevision: 0,
    label: 'Synthetic C7 campaign', kind: 'STANDARD',
    target: { type: 'PRODUCT', ids: [productId] },
    discount: { type: 'PERCENT_BPS', valueMinorOrBps: 500 }, priority: 1,
    startAt: null, endAt: null, minEligibleMinor: 0, maxDiscountMinor: null,
  });
  assert.ok(campaign.result?.result?.campaign?.id, JSON.stringify(campaign));
  const coupon = await call('createAdminCoupon', adminToken, {
    operationId: '00000000-0000-4000-8000-000000000102', expectedRevision: 0,
    label: 'Synthetic C7 coupon', target: { type: 'PRODUCT', ids: [productId] },
    discount: { type: 'FIXED_PER_ITEM', valueMinorOrBps: 100 },
    minEligibleMinor: 0, maxDiscountMinor: 100, globalLimit: 2,
    perUserLimit: 1, startAt: null, endAt: null,
  });
  assert.ok(coupon.result?.result?.coupon?.id, JSON.stringify(coupon));
  const bytes = await sharp({ create: { width: 20, height: 16, channels: 4,
    background: '#b66b42' } }).png().toBuffer();
  const digest = sha256(bytes);
  const mediaBegun = await call('beginAdminMediaUpload', adminToken, {
    operationId: 'fresh-media-begin-01', contentType: 'image/png',
    byteLength: bytes.length, sha256: digest, displayName: 'Synthetic C7 image',
  });
  const ticket = mediaBegun.result?.result;
  assert.match(ticket?.storagePath || '', /^admin-media\/pending\//,
    JSON.stringify(mediaBegun));
  await bucket.file(ticket.storagePath).save(bytes, { resumable: false,
    metadata: { contentType: 'image/png', metadata: {
      uploadId: ticket.uploadId, sha256: digest,
      grantVersion: String(ticket.grantVersion),
    } } });
  const [sourceMetadata] = await bucket.file(ticket.storagePath).getMetadata();
  const finalized = await call('finalizeAdminMediaUpload', adminToken, {
    operationId: 'fresh-media-finalize-01', uploadId: ticket.uploadId,
    objectGeneration: String(sourceMetadata.generation), altText: 'Synthetic C7 image',
  });
  assert.equal(finalized.result?.result?.state, 'COMMITTED', JSON.stringify(finalized));
  const assetId = finalized.result.result.asset.id;
  const asset = (await db.doc(`mediaAssets/${assetId}`).get()).data();
  assert.equal(asset.status, 'APPROVED');
  assert.equal((await bucket.file(asset.full.storagePath).exists())[0], true);
  assert.equal((await bucket.file(asset.thumbnail.storagePath).exists())[0], true);
  const mediaRead = await call('getAdminMedia', adminToken, { assetId });
  assert.equal(mediaRead.result?.result?.asset?.id, assetId, JSON.stringify(mediaRead));
  await db.doc('catalogMigration/c4').set({ state: 'READY', schemaVersion: 1 });
  await db.doc('catalogCounters/legacyId').set({ next: 80001 });
  const imageProduct = await call('saveAdminProduct', adminToken, {
    operationId: 'fresh-media-product-01', patch: {
      name: 'Synthetic media product', categoryId: 'c7fresh_category',
      brandId: 'c7fresh_brand', approvedMediaAssetIds: [assetId],
    },
  });
  assert.equal(imageProduct.result?.result?.product?.thumbnail?.storagePath,
    asset.full.storagePath, JSON.stringify(imageProduct));
  const banner = await call('saveAdminBanner', adminToken, {
    operationId: '00000000-0000-4000-8000-000000000103', expectedRevision: 0,
    title: 'Synthetic C7 banner', subtitle: '', altText: 'Synthetic image',
    mediaAssetId: assetId, placement: 'HOME_HERO',
    destination: { type: 'DISPLAY_ONLY' }, sortOrder: 0,
    startAt: null, endAt: null,
  });
  assert.ok(banner.result?.result?.banner?.id, JSON.stringify(banner));
  assert.equal((await db.doc(`marketingBanners/${banner.result.result.banner.id}`).get())
    .get('mediaAssetId'), assetId);
  console.log('Fresh demo bootstrap, checkout, metrics, shipment, review and return verified.');
}
async function verifyReplay() {
  const release = await db.doc('c7FreshRelease/current').get();
  assert.equal(release.get('state'), 'OPEN');
  assert.equal(release.get('releaseSha'), args.releaseSha);
  assert.equal(release.get('runId'), args.runId);
  const customers = await auth.getUser('c7fresh_customer_001');
  const before = {};
  for (const [key, path, count] of [
    ['orders', 'orders', 2], ['contributions', 'orderMetricContributions', 3],
    ['reviews', 'trustedCustomerReviews', 1], ['media', 'mediaAssets', 1],
    ['banners', 'marketingBanners', 1],
  ]) {
    const snap = await db.collection(path).limit(count + 1).get();
    assert.equal(snap.size, count, `Fixture drift: ${path}`);
    before[key] = snap.docs.map((doc) => doc.id).sort();
  }
  const inventory = (await db.doc('inventory/var_c7fresh_available').get()).get('available');
  assert.equal(inventory, 4);
  async function customerCall(name, data) {
    const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
      + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-trennex', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: customers.email, password: 'demo-only-password-123',
        returnSecureToken: true }),
    });
    assert.equal(response.ok, true);
    const token = (await response.json()).idToken;
    const callable = await fetch(`http://127.0.0.1:5001/demo-trennex/asia-south1/${name}`, {
      method: 'POST', headers: { 'content-type': 'application/json',
        authorization: `Bearer ${token}` }, body: JSON.stringify({ data }),
    });
    return callable.json();
  }
  for (const requestId of ['fresh-checkout-001', 'fresh-checkout-cancel-001']) {
    const request = await db.doc(`users/${customers.uid}/orderRequests/${requestId}`).get();
    assert.equal(request.get('status'), 'PROCESSED');
    const replay = await customerCall('createOrder', { requestId });
    assert.equal(replay.result?.orderId, request.get('orderId'), JSON.stringify(replay));
  }
  for (const [key, path] of [
    ['orders', 'orders'], ['contributions', 'orderMetricContributions'],
    ['reviews', 'trustedCustomerReviews'], ['media', 'mediaAssets'],
    ['banners', 'marketingBanners'],
  ]) {
    const after = await db.collection(path).limit(before[key].length + 1).get();
    assert.deepEqual(after.docs.map((doc) => doc.id).sort(), before[key]);
  }
  assert.equal((await db.doc('inventory/var_c7fresh_available').get()).get('available'),
    inventory);
  console.log('Fresh demo lifecycle rerun preserved orders, contributions, reviews, media, banners and inventory.');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
