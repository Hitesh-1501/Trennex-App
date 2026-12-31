'use strict';

const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { initializeEmptyLedgers } = require('./metric-initialization');
const { drain } = require('./metric-processor');
const { contribution, laneFor, receiptId, LANES } = require('./metric-policy');

if (process.env.GCLOUD_PROJECT !== 'demo-trennex'
    || !/^(127\.0\.0\.1|localhost):8080$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')
    || process.env.GOOGLE_APPLICATION_CREDENTIALS)
  throw Error('DEMO_EMULATOR_ONLY');

async function main() {
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  await initializeEmptyLedgers(db);
  const counts = Array(LANES).fill(0);
  const selected = [];
  for (let index = 0; index < 10000 && selected.length < 81; index += 1) {
    const id = `backlog_order_${index}`;
    const lane = laneFor(id);
    const cap = lane === 0 ? 6 : 5;
    if (counts[lane] >= cap) continue;
    counts[lane] += 1;
    selected.push({ id, lane, sequence: counts[lane] });
  }
  assert.equal(selected.length, 81);
  const batch = db.batch();
  const placedAt = Timestamp.now();
  for (const item of selected) batch.create(db.doc(`orderMetricContributions/${item.id}`),
    contribution({ orderId: item.id, placedAt, totalMinor: 100,
      currency: 'INR', sourceSchemaVersion: 1, lane: item.lane,
      sequence: item.sequence }));
  for (let lane = 0; lane < LANES; lane += 1)
    batch.update(db.doc(`orderMetricIssued/${lane}`), { issued: counts[lane] });
  await batch.commit();
  const first = await drain(db, { generation: 'g1', max: 80 });
  assert.equal(first.inspected, 80);
  assert.equal(first.applied, 80);
  assert.equal(first.failed, 0);
  const second = await drain(db, { generation: 'g1', max: 80 });
  assert.equal(second.failed, 0);
  assert.equal(second.applied, 1);
  let appliedCount = 0;
  for (let lane = 0; lane < LANES; lane += 1) {
    const applied = await db.doc(`orderMetricApplied/g1_${lane}`).get();
    assert.equal(applied.get('applied'), counts[lane]);
    assert.equal(applied.get('watermark'), counts[lane]);
    appliedCount += applied.get('applied');
    for (let sequence = 1; sequence <= counts[lane]; sequence += 1)
      assert.equal((await db.doc(`orderMetricReceipts/${receiptId('g1', lane, sequence)}`)
        .get()).exists, true);
  }
  assert.equal(appliedCount, 81);
  console.log('C7.8 metric backlog passed: 80-cap saturation and 81 receipts recovered.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
