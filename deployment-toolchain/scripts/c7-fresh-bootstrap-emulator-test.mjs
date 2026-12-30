import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { bootstrap, closeAdmission, initializeEmptyData, assertEmptyBusiness }
  from './c7-fresh-bootstrap.mjs';
import { transition, exactReplay } from './c7-fresh-release-state.mjs';
import { recordDeployReceipt } from './c7-fresh-deploy-receipt.mjs';

if (process.env.GCLOUD_PROJECT !== 'demo-trennex'
    || process.env.FIREBASE_PROJECT_ID !== 'demo-trennex'
    || !/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')
    || process.env.GOOGLE_APPLICATION_CREDENTIALS)
  throw Error('C7_FRESH_EMULATOR_ONLY');

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
initializeApp({ projectId: 'demo-trennex' });
const db = getFirestore();
const args = { project: 'trennex-c7-staging', releaseSha: 'a'.repeat(40),
  runId: 'fresh_demo_run_01', operationId: 'fresh_begin_01' };
const proof = { digest: 'b'.repeat(64) }; // Synthetic only; live CLI never accepts this input.

async function main() {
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
  console.log('Fresh demo bootstrap, closed admission, empty metrics and reviews verified.');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
