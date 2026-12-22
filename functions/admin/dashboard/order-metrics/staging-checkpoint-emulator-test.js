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
  await assert.rejects(saveCheckpoint(db, runId, 'g1', 0, first),
    /CHECKPOINT_VERSION_CONFLICT/);
  await assert.rejects(loadCheckpoint(db, runId, 'g2'),
    /CHECKPOINT_IDENTITY_MISMATCH/);
  const second = { ...first, phase: 'DONE', cursor: null };
  assert.equal((await saveCheckpoint(db, runId, 'g1', 1, second)).version, 2);
  assert.deepEqual((await loadCheckpoint(db, runId, 'g1')).state, second);
  console.log('C7 remote checkpoint emulator: passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
