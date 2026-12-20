'use strict';

const assert = require('node:assert/strict');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { initializeEmptyLedgers, finishScan } = require('./metric-initialization');
const { readRegistration, writeRegistration } = require('./metric-registration');
const { checkContribution, receiptId } = require('./metric-policy');
const scheduled = require('../../../index').processOrderMetricContributions;

async function main() {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST?.startsWith('127.0.0.1:'));
  const db = getFirestore();
  await initializeEmptyLedgers(db);
  await finishScan(db, undefined, true);
  const orderId = 'metric_scheduled_1';
  const placedAt = Timestamp.now();
  await db.runTransaction(async (tx) => {
    const registration = await readRegistration(tx, db, orderId);
    tx.create(db.doc(`orders/${orderId}`), { schemaVersion: 1,
      placedAt, status: 'CONFIRMED', currency: 'INR',
      payment: { method: 'COD' }, userId: 'metric_user',
      orderNumber: 'TNX-METRIC-SCHEDULED-1', totalMinor: 500,
      subtotalMinor: 500, shippingMinor: 0, taxMinor: 0,
      discountMinor: 0, itemCount: 1 });
    tx.create(db.doc(`orders/${orderId}/items/1`), { productId: 'metric_product',
      variantId: 'metric_variant', quantity: 1, unitPriceMinor: 500,
      unitMrpMinor: 500, lineTotalMinor: 500, discountMinor: 0 });
    writeRegistration(tx, registration, { orderId, placedAt, totalMinor: 500,
      currency: 'INR', sourceSchemaVersion: 1 });
  });
  const contribution = checkContribution((await db.doc(
    `orderMetricContributions/${orderId}`).get()).data(), orderId);
  assert.equal((await db.doc('orderMetricControl/current').get()).get('active'), 'g1');
  const [one, two] = await Promise.allSettled([scheduled.run({}), scheduled.run({})]);
  assert.ok(one.status === 'fulfilled' || two.status === 'fulfilled',
    JSON.stringify([one.status, two.status]));
  const receipt = db.doc(`orderMetricReceipts/${receiptId('g1',
    contribution.lane, contribution.sequence)}`);
  assert.equal((await receipt.get()).exists, true);
  assert.equal((await db.doc(`orderMetricApplied/g1_${contribution.lane}`).get())
    .get('placedCount'), 1);
  await scheduled.run({});
  assert.equal((await receipt.get()).exists, true);
  assert.equal((await db.doc(`orderMetricApplied/g1_${contribution.lane}`).get())
    .get('placedCount'), 1);
  const issuedRef = db.doc(`orderMetricIssued/${contribution.lane}`);
  const issuedData = (await issuedRef.get()).data();
  await issuedRef.delete();
  await assert.rejects(scheduled.run({}),
    { message: 'ORDER_METRIC_PROCESSING_UNAVAILABLE' });
  await issuedRef.create(issuedData);
  console.log('C7.2.5 scheduled export local handler passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
