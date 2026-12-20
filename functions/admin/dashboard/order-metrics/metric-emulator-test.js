'use strict';

const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { initializeEmptyLedgers, finishScan,
  beginRebuild, activateRebuild } = require('./metric-initialization');
const { readRegistration, writeRegistration } = require('./metric-registration');
const { processOne, advanceLane, drain } = require('./metric-processor');
const { certify } = require('./metric-certification');
const { loadMaterializedOrders } = require('./metric-dashboard');
const { utcWindow } = require('../dashboard-metrics');
const { laneFor, checkContribution, receiptId } = require('./metric-policy');
const reconciliation = require('./metric-reconciliation');

async function main() {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  await initializeEmptyLedgers(db);
  const empty = await finishScan(db, undefined, true);
  assert.equal(empty.state, 'ACTIVE');
  const first = await certify(db);
  assert.equal(first.state, 'VERIFIED_COMPLETE');
  const window = utcWindow(Date.now(), 7);
  const before = await loadMaterializedOrders(db, window, []);
  assert.equal(before.integrityState, 'VERIFIED_COMPLETE');
  assert.equal(before.totalPlacedOrders, 0);
  const orderId = 'metric_test_order_1';
  async function register(id, totalMinor, placedAt = Timestamp.now()) {
    await db.runTransaction(async (tx) => {
      const reg = await readRegistration(tx, db, id);
      const order = db.doc(`orders/${id}`);
      tx.create(order, { schemaVersion: 1, placedAt, status: 'CONFIRMED',
      currency: 'INR', payment: { method: 'COD' }, userId: 'metric_user',
      orderNumber: `TNX-${id.toUpperCase().replaceAll('_', '-')}`,
      totalMinor, subtotalMinor: totalMinor,
      shippingMinor: 0, taxMinor: 0, discountMinor: 0, itemCount: 1 });
      tx.create(order.collection('items').doc('1'), { productId: 'metric_product',
        variantId: 'metric_variant', quantity: 1, unitPriceMinor: totalMinor,
        unitMrpMinor: totalMinor, lineTotalMinor: totalMinor, discountMinor: 0 });
      writeRegistration(tx, reg, { orderId: id, placedAt, totalMinor,
        currency: 'INR', sourceSchemaVersion: 1 });
    });
  }
  await register(orderId, 1250);
  const contributionSnap = await db.doc(`orderMetricContributions/${orderId}`).get();
  const contribution = checkContribution(contributionSnap.data(), orderId);
  assert.equal(contribution.lane, laneFor(orderId));
  assert.equal((await loadMaterializedOrders(db, window, [])).integrityState, 'VERIFIED_AS_OF');
  assert.equal(await processOne(db, 'g1', orderId), 'APPLIED');
  assert.equal(await processOne(db, 'g1', orderId), 'ALREADY_APPLIED');
  await advanceLane(db, 'g1', contribution.lane);
  const next = await certify(db);
  assert.equal(next.state, 'VERIFIED_COMPLETE');
  const after = await loadMaterializedOrders(db, window, []);
  assert.equal(after.integrityState, 'VERIFIED_COMPLETE');
  assert.equal(after.totalPlacedOrders, 1);
  assert.equal(after.placedOrderValue.minor, 1250);
  assert.equal(after.activity.at(-1).count, 1);
  const appliedRef = db.doc(`orderMetricApplied/g1_${contribution.lane}`);
  const totalRef = db.doc(`orderMetricTotals/g1/shards/${contribution.lane}`);
  await Promise.all([appliedRef.update({ placedValueMinor: 1251 }),
    totalRef.update({ placedValueMinor: 1251 })]);
  assert.equal((await loadMaterializedOrders(db, window, [])).integrityState, 'INVALID');
  await Promise.all([appliedRef.update({ placedValueMinor: 1250 }),
    totalRef.update({ placedValueMinor: 1250 })]);
  assert.equal((await loadMaterializedOrders(db, window, [])).integrityState,
    'VERIFIED_COMPLETE');
  await beginRebuild(db, 'g2');
  assert.equal((await finishScan(db, 'g2', true)).state, 'ACTIVE');
  assert.equal((await drain(db, { generation: 'g2' })).applied, 1);
  await advanceLane(db, 'g2', contribution.lane);
  assert.equal((await certify(db, { generation: 'g2' })).state,
    'VERIFIED_COMPLETE');
  let state = reconciliation.fresh('g2');
  for (let page = 0; page < 20 && state.phase !== 'DONE'; page += 1)
    state = await reconciliation.step(db, state);
  assert.equal(state.phase, 'DONE');
  assert.deepEqual(state.issues, {});
  await reconciliation.verify(db, state);
  assert.equal((await activateRebuild(db, 'g2')).state, 'ACTIVE');
  const rebuilt = await loadMaterializedOrders(db, window, []);
  assert.equal(rebuilt.generation, 'g2');
  assert.equal(rebuilt.totalPlacedOrders, 1);
  const sameLane = [];
  for (let i = 0; i < 1000 && sameLane.length < 2; i += 1) {
    const id = `metric_gap_${i}`;
    if (laneFor(id) === contribution.lane) sameLane.push(id);
  }
  assert.equal(sameLane.length, 2);
  await Promise.all(sameLane.map((id) => register(id, 100)));
  const pending = await Promise.all(sameLane.map(async (id) =>
    checkContribution((await db.doc(`orderMetricContributions/${id}`).get()).data(), id)));
  assert.deepEqual(pending.map((item) => item.sequence).sort(), [2, 3]);
  const later = pending.find((item) => item.sequence === 3);
  const earlier = pending.find((item) => item.sequence === 2);
  assert.equal(await processOne(db, 'g2', later.orderId), 'APPLIED');
  assert.equal(await advanceLane(db, 'g2', later.lane), 1);
  assert.equal((await certify(db, { generation: 'g2' })).state, 'PENDING');
  assert.equal((await loadMaterializedOrders(db, window, [])).integrityState,
    'VERIFIED_AS_OF');
  assert.equal(await processOne(db, 'g2', earlier.orderId), 'APPLIED');
  assert.equal(await advanceLane(db, 'g2', earlier.lane), 3);
  assert.equal((await certify(db, { generation: 'g2' })).state,
    'VERIFIED_COMPLETE');
  const nextUtcDay = await loadMaterializedOrders(db,
    utcWindow(Date.now() + 86_400_000, 7), []);
  assert.equal(nextUtcDay.integrityState, 'VERIFIED_AS_OF');
  assert.equal(nextUtcDay.activity, null);
  const oldDay = Timestamp.fromDate(new Date(Date.now() - 45 * 86_400_000));
  const oldIds = [];
  for (let i = 0; i < 1000 && oldIds.length < 2; i += 1) {
    const id = `metric_old_${i}`;
    if (laneFor(id) === contribution.lane) oldIds.push(id);
  }
  await register(oldIds[0], 100, oldDay);
  await register(oldIds[1], 50, oldDay);
  assert.equal(await processOne(db, 'g2', oldIds[0]), 'APPLIED');
  const oldShard = db.doc(`orderMetricDays/g2_${oldDay.toDate().toISOString().slice(0, 10)}`
    + `/shards/${contribution.lane}`);
  const oldShardData = (await oldShard.get()).data();
  await oldShard.delete();
  await assert.rejects(processOne(db, 'g2', oldIds[1]),
    { message: 'MISSING_METRIC_SHARD' });
  await oldShard.set({ ...oldShardData, placedValueMinor: 101 });
  await assert.rejects(processOne(db, 'g2', oldIds[1]),
    { message: 'COUNTER_DRIFT' });
  await oldShard.set(oldShardData);
  const oldMarker = db.doc(`orderMetricDayMarkers/g2_${oldDay.toDate()
    .toISOString().slice(0, 10)}_${contribution.lane}`);
  const oldMarkerData = (await oldMarker.get()).data();
  await oldMarker.delete();
  await assert.rejects(processOne(db, 'g2', oldIds[1]),
    { message: 'MISSING_DAY_MARKER' });
  await oldMarker.set(oldMarkerData);
  const firstReceipt = db.doc(`orderMetricReceipts/${receiptId('g2',
    contribution.lane, 4)}`);
  const firstReceiptData = (await firstReceipt.get()).data();
  await firstReceipt.update({ digest: 'conflicting' });
  await assert.rejects(processOne(db, 'g2', oldIds[0]),
    { message: 'CONFLICTING_RECEIPT' });
  await firstReceipt.set(firstReceiptData);
  const firstContribution = db.doc(`orderMetricContributions/${oldIds[0]}`);
  const firstContributionData = (await firstContribution.get()).data();
  await firstContribution.delete();
  await assert.rejects(advanceLane(db, 'g2', contribution.lane),
    { message: 'ORPHANED_RECEIPT' });
  await firstContribution.set(firstContributionData);
  const generationRef = db.doc('orderMetricGenerations/g2');
  await generationRef.update({ state: 'RECONCILIATION_REQUIRED' });
  assert.equal((await loadMaterializedOrders(db, window, [])).integrityState,
    'RECONCILIATION_REQUIRED');
  await generationRef.update({ state: 'INVALID' });
  assert.equal((await loadMaterializedOrders(db, window, [])).integrityState,
    'INVALID');
  assert.equal((await db.doc(`orderMetricReceipts/${receiptId('g2',
    contribution.lane, 5)}`).get()).exists,
    false);
  console.log('C7.2.5 metric emulator smoke passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
