'use strict';

const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { initializeEmptyLedgers } = require('./metric-initialization');
const { readRegistration, writeRegistration } = require('./metric-registration');
const { processOne, advanceLane } = require('./metric-processor');
const { laneFor, receiptId } = require('./metric-policy');

if (process.env.GCLOUD_PROJECT !== 'demo-trennex'
    || !/^(127\.0\.0\.1|localhost):8080$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')
    || process.env.GOOGLE_APPLICATION_CREDENTIALS)
  throw Error('DEMO_EMULATOR_ONLY');

async function main() {
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  await initializeEmptyLedgers(db);
  const id = 'metric_overlap_order';
  const lane = laneFor(id);
  await db.runTransaction(async (tx) => {
    const registration = await readRegistration(tx, db, id);
    writeRegistration(tx, registration, { orderId: id, placedAt: Timestamp.now(),
      totalMinor: 1000, currency: 'INR', sourceSchemaVersion: 1 });
  });
  const results = await Promise.all([
    processOne(db, 'g1', id), processOne(db, 'g1', id),
  ]);
  assert.deepEqual(results.sort(), ['ALREADY_APPLIED', 'APPLIED']);
  assert.equal(await advanceLane(db, 'g1', lane), 1);
  const applied = await db.doc(`orderMetricApplied/g1_${lane}`).get();
  assert.equal(applied.get('applied'), 1);
  assert.equal(applied.get('watermark'), 1);
  assert.equal(applied.get('placedValueMinor'), 1000);
  const receipt = await db.doc(`orderMetricReceipts/${receiptId('g1', lane, 1)}`).get();
  assert.equal(receipt.exists, true);
  console.log('C7.8 metric overlap passed: one receipt, one logical application.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
