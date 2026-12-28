'use strict';

const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

if (process.env.GCLOUD_PROJECT !== 'demo-trennex'
    || !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || ''))
  throw Error('DEMO_EMULATOR_ONLY');

async function main() {
  const { loadCheckpoint, saveCheckpoint } = await import(
    '../../../../deployment-toolchain/scripts/c7-remote-checkpoint.mjs');
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const runId = 'checkpoint_demo_01';
  assert.deepEqual(await loadCheckpoint(db, runId, 'g1'), { version: 0, state: null });
  const first = { generation: 'g1', phase: 'ORDERS', cursor: 'order_01',
    expectedDays: Object.fromEntries(Array.from({ length: 2000 }, (_, i) =>
      [`key_${i}`, { placedCount: i, placedValueMinor: i * 100 }])) };
  const saved = await saveCheckpoint(db, runId, 'g1', 0, first);
  assert.equal(saved.version, 1);
  assert.deepEqual(await loadCheckpoint(db, runId, 'g1'), { version: 1, state: first });
  // A crash before pointer publication leaves chunks that are never treated
  // as a committed checkpoint. A restart can publish the same content safely.
  const interruptedRun = 'checkpoint_interrupted_01';
  const interrupted = { generation: 'g1', phase: 'ORDERS', cursor: 'order_02' };
  const interruptedDigest = require('node:crypto').createHash('sha256')
    .update(JSON.stringify(interrupted)).digest('hex');
  await db.doc(`c7MetricOperatorRuns/${interruptedRun}/checkpoints/${interruptedDigest}`
    + '/chunks/0').create({ schemaVersion: 1, index: 0,
    text: JSON.stringify(interrupted) });
  assert.deepEqual(await loadCheckpoint(db, interruptedRun, 'g1'),
    { version: 0, state: null });
  assert.equal((await saveCheckpoint(db, interruptedRun, 'g1', 0, interrupted)).version, 1);
  assert.deepEqual((await loadCheckpoint(db, interruptedRun, 'g1')).state, interrupted);
  await assert.rejects(saveCheckpoint(db, runId, 'g1', 0, first),
    /CHECKPOINT_VERSION_CONFLICT/);
  await assert.rejects(loadCheckpoint(db, runId, 'g2'),
    /CHECKPOINT_IDENTITY_MISMATCH/);
  const second = { ...first, phase: 'DONE', cursor: null };
  assert.equal((await saveCheckpoint(db, runId, 'g1', 1, second)).version, 2);
  assert.deepEqual((await loadCheckpoint(db, runId, 'g1')).state, second);
  await db.doc(`c7MetricOperatorRuns/${runId}/checkpoints/${saved.digest}/chunks/0`)
    .update({ text: 'corrupted' });
  assert.deepEqual((await loadCheckpoint(db, runId, 'g1')).state, second);
  await db.doc(`c7MetricOperatorRuns/${runId}/checkpoints/`
    + `${(await db.doc(`c7MetricOperatorRuns/${runId}`).get()).get('digest')}/chunks/0`)
    .update({ text: 'corrupted' });
  await assert.rejects(loadCheckpoint(db, runId, 'g1'),
    /CHECKPOINT_CHUNK_MISSING|CHECKPOINT_DIGEST_MISMATCH/);
  await assert.rejects(saveCheckpoint(db, 'checkpoint_oversize_01', 'g1', 0,
    { generation: 'g1', payload: 'x'.repeat(12_800_001) }), /CHECKPOINT_SIZE_LIMIT/);
  console.log('C7 remote checkpoint emulator: passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
