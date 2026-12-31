'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { initializeEmptyLedgers, scanPage, finishScan, beginRebuild,
  activateRebuild } = require('./metric-initialization');
const { readRegistration, writeRegistration } = require('./metric-registration');
const { processOne, advanceLane, drain } = require('./metric-processor');
const { certify } = require('./metric-certification');
const { loadMaterializedOrders } = require('./metric-dashboard');
const { laneFor, checkContribution, receiptId, zero, LANES } = require('./metric-policy');
const reconciliation = require('./metric-reconciliation');
const { utcWindow } = require('../dashboard-metrics');

assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST?.startsWith('127.0.0.1:'));
initializeApp({ projectId: 'demo-trennex' });
const db = getFirestore();

function orderFields(id, amount, placedAt, status = 'CONFIRMED') {
  return { schemaVersion: 1, placedAt, status, currency: 'INR',
    payment: { method: 'COD' }, userId: 'metric_recovery_user',
    orderNumber: `TNX-${id.toUpperCase().replaceAll('_', '-')}`,
    totalMinor: amount, subtotalMinor: amount, shippingMinor: 0,
    taxMinor: 0, discountMinor: 0, itemCount: 1 };
}
function itemFields(amount) {
  return { productId: 'metric_product', variantId: 'metric_variant',
    quantity: 1, unitPriceMinor: amount, unitMrpMinor: amount,
    lineTotalMinor: amount, discountMinor: 0 };
}
async function register(id, amount, placedAt = Timestamp.now(), withOrder = true) {
  await db.runTransaction(async (tx) => {
    const reg = await readRegistration(tx, db, id);
    if (withOrder) {
      const order = db.doc(`orders/${id}`);
      tx.create(order, orderFields(id, amount, placedAt));
      tx.create(order.collection('items').doc('1'), itemFields(amount));
    }
    writeRegistration(tx, reg, { orderId: id, placedAt,
      totalMinor: amount, currency: 'INR', sourceSchemaVersion: 1 });
  });
  return checkContribution((await db.doc(`orderMetricContributions/${id}`).get()).data(), id);
}
async function historical(id, amount, placedAt) {
  const order = db.doc(`orders/${id}`);
  const batch = db.batch();
  batch.create(order, orderFields(id, amount, placedAt));
  batch.create(order.collection('items').doc('1'), itemFields(amount));
  await batch.commit();
}
async function reconciled(generation) {
  let state = reconciliation.fresh(generation);
  for (let i = 0; i < 40 && state.phase !== 'DONE'; i += 1)
    state = await reconciliation.step(db, state);
  assert.equal(state.phase, 'DONE');
  return state;
}
async function identity(role) {
  const email = `metric-recovery-${role}@example.test`;
  const user = await getAuth().createUser({ email, password: 'test-password-123' });
  if (role === 'admin') {
    await getAuth().setCustomUserClaims(user.uid, { trennexRole: 'admin' });
    await db.doc(`adminRoleGrants/${user.uid}`).set({ targetUid: user.uid,
      active: true, operationState: 'SUCCEEDED', version: 1, scopes: ['orders'] });
  }
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
    + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-trennex', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'test-password-123', returnSecureToken: true }),
  });
  assert.equal(response.ok, true);
  return { user, token: (await response.json()).idToken };
}
async function call(name, token, data) {
  const host = process.env.TRENNEX_FUNCTIONS_EMULATOR_HOST || '127.0.0.1:5001';
  const response = await fetch(`http://${host}/demo-trennex/asia-south1/${name}`, {
    method: 'POST', headers: { 'content-type': 'application/json',
      authorization: `Bearer ${token}` }, body: JSON.stringify({ data }),
  });
  return response.json();
}
async function checkoutDuringInitialization() {
  const admin = await identity('admin');
  const customer = await identity('customer');
  const product = db.doc('products/prd_metric_recovery');
  const variant = product.collection('variants').doc('var_metric_recovery');
  await product.set({ status: 'ACTIVE', legacyId: Date.now(), name: 'Recovery product',
    thumbnail: { url: 'https://example.test/product.png' } });
  await variant.set({ active: true, sku: 'METRIC-RECOVERY', name: 'Standard',
    priceMinor: 1000, mrpMinor: 1000, attributes: {} });
  await db.doc(`inventory/${variant.id}`).set({ productId: product.id,
    variantId: variant.id, onHand: 2, available: 2, reserved: 0,
    lowStockThreshold: 0, revision: 1 });
  const requestId = 'checkout-metric-recovery';
  await db.doc(`users/${customer.user.uid}/orderRequests/${requestId}`).set({
    schemaVersion: 1, status: 'PENDING',
    items: [{ productId: product.id, variantId: variant.id, quantity: 1 }],
    itemCount: 1, shippingAddress: { address: 'Private street' },
    recipient: { name: 'Private customer' }, payment: { method: 'COD' },
    createdAt: Timestamp.now(),
  });
  const created = await call('createOrder', customer.token, { requestId });
  assert.ok(created.result?.orderId, JSON.stringify(created));
  const id = created.result.orderId;
  const before = (await db.doc(`orderMetricContributions/${id}`).get()).data();
  const packed = await call('transitionAdminOrder', admin.token, { orderId: id,
    action: 'MARK_PACKED', expectedRevision: 0,
    operationId: 'metric-recovery-pack-1' });
  assert.equal(packed.result?.result?.status, 'PACKED', JSON.stringify(packed));
  const after = (await db.doc(`orderMetricContributions/${id}`).get()).data();
  assert.equal(after.digest, before.digest);
  assert.equal(after.totalMinor, before.totalMinor);
  assert.equal(after.placedAt.toMillis(), before.placedAt.toMillis());
  assert.equal(after.day, before.day);
  return id;
}

async function initialization() {
  await initializeEmptyLedgers(db);
  await require('../../checkout-admission-test-helper').openDemoAdmission(db);
  const old = Timestamp.fromDate(new Date('2025-01-01T23:59:59.000Z'));
  const newDay = Timestamp.fromDate(new Date('2025-01-02T00:00:01.000Z'));
  for (let i = 0; i < 26; i += 1)
    await historical(`hist_${String(i).padStart(2, '0')}`, 100 + i,
      i % 2 ? newDay : old);
  assert.equal((await certify(db)).state, 'UNAVAILABLE');
  assert.equal((await loadMaterializedOrders(db, utcWindow(Date.now(), 7), []))
    .integrityState, 'INITIALIZING');
  const first = await scanPage(db);
  assert.equal(first.scanned, 25);
  assert.equal(first.registered, 25);
  const checkpoint = (await db.doc('orderMetricGenerations/g1').get()).get('lastOrderId');
  assert.equal(checkpoint, 'hist_24');
  const liveId = await checkoutDuringInitialization();
  const restarted = spawnSync(process.execPath, [__filename, 'resume'], {
    env: process.env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(restarted.status, 0,
    `${restarted.stdout || ''}${restarted.stderr || ''}`);
  assert.equal((await db.doc('orderMetricGenerations/g1').get()).get('lastOrderId'), liveId);
  const issuedBeforeReplay = await Promise.all(Array.from({ length: LANES },
    (_, lane) => db.doc(`orderMetricIssued/${lane}`).get()));
  await db.doc('orderMetricGenerations/g1').update({ lastOrderId: null });
  const replay = await scanPage(db);
  assert.equal(replay.scanned, 25);
  assert.equal(replay.registered, 0);
  const issuedAfterReplay = await Promise.all(Array.from({ length: LANES },
    (_, lane) => db.doc(`orderMetricIssued/${lane}`).get()));
  assert.deepEqual(issuedAfterReplay.map((s) => s.get('issued')),
    issuedBeforeReplay.map((s) => s.get('issued')));
  assert.equal((await certify(db)).state, 'UNAVAILABLE');
  assert.equal((await finishScan(db, undefined, true)).state, 'ACTIVE');
  assert.equal((await certify(db)).state, 'PENDING');
  for (let i = 0; i < 26; i += 1) {
    const id = `hist_${String(i).padStart(2, '0')}`;
    const item = checkContribution((await db.doc(`orderMetricContributions/${id}`).get()).data(), id);
    assert.equal(item.totalMinor, 100 + i);
    assert.equal(item.placedAt.toMillis(), (i % 2 ? newDay : old).toMillis());
    assert.equal(item.day, i % 2 ? '2025-01-02' : '2025-01-01');
  }
  assert.equal((await db.doc(`orders/${liveId}`).get()).get('status'), 'PACKED');
  await beginRebuild(db, 'g2');
  await historical('zz_bad_item', 200, Timestamp.now());
  await db.doc('orders/zz_bad_item/items/1').delete();
  await historical('zz_bad_order', 200, Timestamp.now());
  await db.doc('orders/zz_bad_order').update({ placedAt: 'not-a-timestamp' });
  let result;
  do { result = await finishScan(db, 'g2', true); }
  while (result.state === 'INITIALIZING');
  assert.equal(result.state, 'INCOMPLETE');
  assert.ok((await db.doc('orderMetricGenerations/g2').get()).get('invalidCount') >= 2);
  assert.equal((await db.doc('orderMetricHistoricalIssues/g2_zz_bad_item').get())
    .get('code'), 'INVALID_PURCHASED_ITEMS');
  assert.equal((await db.doc('orderMetricHistoricalIssues/g2_zz_bad_order').get())
    .get('code'), 'MISSING_PLACEMENT_TIMESTAMP');
  assert.equal((await certify(db, { generation: 'g2' })).state, 'UNAVAILABLE');
  await assert.rejects(activateRebuild(db, 'g2'), { message: 'CANDIDATE_NOT_CERTIFIED' });
  console.log('C7.2.5 historical recovery emulator passed');
}

async function resumeInitialization() {
  assert.equal((await db.doc('orderMetricGenerations/g1').get()).get('lastOrderId'),
    'hist_24');
  const resumed = await scanPage(db);
  assert.equal(resumed.scanned, 2);
  assert.equal(resumed.registered, 1);
}

function pickIds(prefix, count, lane = null, exclude = []) {
  const ids = [];
  for (let i = 0; i < 10000 && ids.length < count; i += 1) {
    const id = `${prefix}_${i}`;
    const current = laneFor(id);
    if ((lane === null || current === lane) && !exclude.includes(current)) ids.push(id);
  }
  assert.equal(ids.length, count);
  return ids;
}
async function processor() {
  await initializeEmptyLedgers(db);
  assert.equal((await finishScan(db, undefined, true)).state, 'ACTIVE');
  const first = pickIds('poison', 1)[0];
  const same = pickIds('valid_same', 1, laneFor(first))[0];
  const other = pickIds('valid_other', 1, null, [laneFor(first)])[0];
  const bad = await register(first, 100);
  const sameItem = await register(same, 200);
  const otherItem = await register(other, 300);
  assert.equal(sameItem.sequence, 2);
  const badRef = db.doc(`orderMetricContributions/${first}`);
  await badRef.update({ digest: 'poisoned' });
  const drained = await drain(db, { max: 40 });
  assert.equal(drained.failed, 1);
  assert.equal(drained.applied, 2);
  assert.equal((await db.doc(`orderMetricFailures/g1_${first}`).get())
    .get('code'), 'CONTRIBUTION_DIGEST_MISMATCH');
  assert.equal((await db.doc(`orderMetricApplied/g1_${bad.lane}`).get())
    .get('watermark'), 0);
  assert.equal((await db.doc(`orderMetricApplied/g1_${otherItem.lane}`).get())
    .get('watermark'), 1);
  assert.equal((await certify(db)).state, 'PENDING');
  await badRef.update({ digest: bad.digest });
  const recovered = await drain(db, { max: 40 });
  assert.equal(recovered.applied, 1);
  assert.equal((await db.doc(`orderMetricApplied/g1_${bad.lane}`).get())
    .get('watermark'), 2);
  assert.equal((await db.doc(`orderMetricApplied/g1_${bad.lane}`).get())
    .get('placedCount'), 2);
  assert.equal((await certify(db)).state, 'VERIFIED_COMPLETE');
  assert.equal((await db.doc(`orderMetricFailures/g1_${first}`).get()).exists, true);
  const freeLanes = [bad.lane, otherItem.lane];
  const allTimeId = pickIds('overflow_all', 1, null, freeLanes)[0];
  const allTime = await register(allTimeId, 10);
  const allApplied = db.doc(`orderMetricApplied/g1_${allTime.lane}`);
  const allTotal = db.doc(`orderMetricTotals/g1/shards/${allTime.lane}`);
  await allApplied.update({ placedValueMinor: Number.MAX_SAFE_INTEGER });
  await allTotal.set({ schemaVersion: 1, generation: 'g1', lane: allTime.lane,
    day: null, currency: 'INR', ...zero(),
    placedValueMinor: Number.MAX_SAFE_INTEGER });
  await assert.rejects(processOne(db, 'g1', allTimeId),
    { message: 'INVALID_METRIC_INTEGER' });
  assert.equal((await allApplied.get()).get('applied'), 0);
  assert.equal((await db.doc(`orderMetricReceipts/${receiptId('g1', allTime.lane,
    allTime.sequence)}`).get()).exists, false);
  assert.equal((await db.doc(`orderMetricDays/g1_${allTime.day}/shards/${allTime.lane}`).get())
    .exists, false);
  await allApplied.update({ placedValueMinor: 0 });
  await allTotal.delete();
  const dayId = pickIds('overflow_day', 1, null, [...freeLanes, allTime.lane])[0];
  const day = await register(dayId, 10);
  const dayApplied = db.doc(`orderMetricApplied/g1_${day.lane}`);
  const dayRef = db.doc(`orderMetricDays/g1_${day.day}/shards/${day.lane}`);
  const markerRef = db.doc(`orderMetricDayMarkers/g1_${day.day}_${day.lane}`);
  const huge = { ...zero(), placedValueMinor: Number.MAX_SAFE_INTEGER };
  await dayApplied.update({ days: { [day.day]: huge } });
  await dayRef.set({ schemaVersion: 1, generation: 'g1', lane: day.lane,
    day: day.day, currency: 'INR', ...huge });
  await markerRef.set({ schemaVersion: 1, generation: 'g1', lane: day.lane,
    day: day.day, ...huge });
  await assert.rejects(processOne(db, 'g1', dayId),
    { message: 'INVALID_METRIC_INTEGER' });
  assert.equal((await dayApplied.get()).get('applied'), 0);
  assert.equal((await db.doc(`orderMetricReceipts/${receiptId('g1', day.lane,
    day.sequence)}`).get()).exists, false);
  assert.equal((await db.doc(`orderMetricTotals/g1/shards/${day.lane}`).get()).exists, false);
  await dayApplied.update({ days: {} });
  await dayRef.delete();
  await markerRef.delete();
  const abortId = pickIds('abort_after_writes', 1, null,
    [...freeLanes, allTime.lane, day.lane])[0];
  const abortItem = await register(abortId, 10);
  const abortApplied = db.doc(`orderMetricApplied/g1_${abortItem.lane}`);
  const failingDb = { doc: db.doc.bind(db), runTransaction: (callback) =>
    db.runTransaction((tx) => callback(new Proxy(tx, { get(target, key) {
      if (key === 'update') return (ref, ...args) => {
        if (ref.path === abortApplied.path) throw new Error('INJECTED_TX_ABORT');
        return target.update(ref, ...args);
      };
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    } }))) };
  await assert.rejects(processOne(failingDb, 'g1', abortId),
    { message: 'INJECTED_TX_ABORT' });
  assert.equal((await db.doc(`orderMetricReceipts/${receiptId('g1', abortItem.lane,
    abortItem.sequence)}`).get()).exists, false);
  assert.equal((await db.doc(`orderMetricTotals/g1/shards/${abortItem.lane}`).get()).exists, false);
  assert.equal((await db.doc(`orderMetricDays/g1_${abortItem.day}/shards/${abortItem.lane}`)
    .get()).exists, false);
  assert.equal((await db.doc(`orderMetricDayMarkers/g1_${abortItem.day}_${abortItem.lane}`)
    .get()).exists, false);
  assert.equal((await abortApplied.get()).get('applied'), 0);
  assert.equal(await processOne(db, 'g1', abortId), 'APPLIED');
  await advanceLane(db, 'g1', abortItem.lane);
  const issuedRef = db.doc(`orderMetricIssued/${allTime.lane}`);
  const issuedData = (await issuedRef.get()).data();
  await issuedRef.delete();
  await assert.rejects(processOne(db, 'g1', allTimeId),
    { message: 'UNREGISTERED_CONTRIBUTION' });
  await issuedRef.create(issuedData);
  const orphanId = pickIds('orphan_contribution', 1)[0];
  await register(orphanId, 10, Timestamp.now(), false);
  const state = await reconciled('g1');
  assert.ok(state.issues.ORPHANED_CONTRIBUTION >= 1, JSON.stringify(state.issues));
  await assert.rejects(reconciliation.verify(db, state),
    { message: 'RECONCILIATION_INCOMPLETE' });
  console.log('C7.2.5 processor failure recovery emulator passed');
}

async function certificateRecovery() {
  await initializeEmptyLedgers(db);
  assert.equal((await finishScan(db, undefined, true)).state, 'ACTIVE');
  const first = await register('certificate_order_1', 100);
  assert.equal(await processOne(db, 'g1', first.orderId), 'APPLIED');
  await advanceLane(db, 'g1', first.lane);
  const start = Date.now();
  const ids = [];
  for (let i = 0; i < 34; i += 1) {
    const result = await certify(db, { now: start + i * 86_400_000 });
    assert.equal(result.state, 'VERIFIED_COMPLETE');
    ids.push(result.id);
  }
  assert.equal(new Set(ids).size, 34);
  const genRef = db.doc('orderMetricGenerations/g1');
  const gen = await genRef.get();
  assert.equal(gen.get('recentCertificates').length, 32);
  assert.equal(gen.get('currentCertificate'), ids.at(-1));
  assert.equal((await db.collection('orderMetricCertificates').get()).size, 32);
  assert.equal((await db.doc(`orderMetricCertificates/${ids[0]}`).get()).exists, false);
  assert.equal((await db.doc(`orderMetricCertificates/${ids.at(-1)}`).get()).exists, true);
  assert.equal((await db.doc(`orderMetricContributions/${first.orderId}`).get()).exists, true);
  assert.equal((await db.doc(`orderMetricReceipts/${receiptId('g1', first.lane,
    first.sequence)}`).get()).exists, true);
  assert.equal((await db.doc(`orderMetricDayMarkers/g1_${first.day}_${first.lane}`).get())
    .exists, true);
  const currentWindow = utcWindow(Date.now(), 7);
  const current = await loadMaterializedOrders(db, currentWindow, []);
  assert.equal(current.integrityState, 'VERIFIED_AS_OF');
  assert.equal(current.totalPlacedOrders, 1);
  assert.equal(current.activity, null);
  await beginRebuild(db, 'g2');
  await assert.rejects(activateRebuild(db, 'g2'),
    { message: 'CANDIDATE_NOT_CERTIFIED' });
  assert.equal((await finishScan(db, 'g2', true)).state, 'ACTIVE');
  assert.equal((await certify(db, { generation: 'g2' })).state, 'PENDING');
  await assert.rejects(activateRebuild(db, 'g2'),
    { message: 'CANDIDATE_NOT_CERTIFIED' });
  assert.equal(await processOne(db, 'g2', first.orderId), 'APPLIED');
  await advanceLane(db, 'g2', first.lane);
  assert.equal((await certify(db, { generation: 'g2' })).state, 'VERIFIED_COMPLETE');
  await assert.rejects(activateRebuild(db, 'g2'),
    { message: 'CANDIDATE_NOT_CERTIFIED' });
  const totalRef = db.doc(`orderMetricTotals/g2/shards/${first.lane}`);
  await totalRef.update({ placedValueMinor: 101 });
  const inconsistent = await reconciled('g2');
  assert.ok(inconsistent.issues.COUNTER_DRIFT >= 1, JSON.stringify(inconsistent.issues));
  await assert.rejects(reconciliation.verify(db, inconsistent),
    { message: 'RECONCILIATION_INCOMPLETE' });
  await totalRef.update({ placedValueMinor: 100 });
  const stale = await reconciled('g2');
  assert.deepEqual(stale.issues, {});
  await reconciliation.verify(db, stale);
  const second = await register('certificate_order_2', 200);
  await assert.rejects(reconciliation.verify(db, stale),
    { message: 'CONCURRENT_REGISTRATION' });
  await assert.rejects(activateRebuild(db, 'g2'),
    { message: 'CANDIDATE_HAS_PENDING_CONTRIBUTIONS' });
  assert.equal(await processOne(db, 'g2', second.orderId), 'APPLIED');
  await advanceLane(db, 'g2', second.lane);
  assert.equal((await certify(db, { generation: 'g2' })).state, 'VERIFIED_COMPLETE');
  const complete = await reconciled('g2');
  assert.deepEqual(complete.issues, {});
  await reconciliation.verify(db, complete);
  assert.equal((await activateRebuild(db, 'g2')).state, 'ACTIVE');
  assert.equal((await db.doc('orderMetricControl/current').get()).get('active'), 'g2');
  assert.equal((await loadMaterializedOrders(db, currentWindow, []))
    .integrityState, 'VERIFIED_COMPLETE');
  const candidate = db.doc('orderMetricGenerations/g2');
  await candidate.update({ state: 'RECONCILIATION_REQUIRED' });
  const reconcileRequired = await loadMaterializedOrders(db, currentWindow, []);
  assert.equal(reconcileRequired.integrityState, 'RECONCILIATION_REQUIRED');
  assert.equal(reconcileRequired.totalPlacedOrders, null);
  assert.equal(reconcileRequired.placedOrderValue.available, false);
  await candidate.update({ state: 'INVALID' });
  const invalid = await loadMaterializedOrders(db, currentWindow, []);
  assert.equal(invalid.integrityState, 'INVALID');
  assert.equal(invalid.totalPlacedOrders, null);
  assert.equal(invalid.placedOrderValue.available, false);
  console.log('C7.2.5 certificate and activation recovery emulator passed');
}

const mode = process.argv[2];
const actions = { initialization, resume: resumeInitialization,
  processor, certificate: certificateRecovery };
if (!Object.hasOwn(actions, mode)) throw new Error('INVALID_RECOVERY_TEST_MODE');
actions[mode]().catch((error) => { console.error(error); process.exitCode = 1; });
