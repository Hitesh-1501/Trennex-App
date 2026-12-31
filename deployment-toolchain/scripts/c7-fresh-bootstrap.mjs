import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { assertFreshExecution, parseFreshArgs, FRESH_PROJECT }
  from './c7-fresh-identity.mjs';
import { authenticatedFreshGet, collectFreshPlatform }
  from './c7-fresh-collector.mjs';
import { authenticatedFreshArtifactGet } from './c7-fresh-artifact-evidence.mjs';
import { captureFreshPreflight, verifyFreshPreflight }
  from './c7-fresh-preflight-receipt.mjs';
import { transition, inspect, exactReplay } from './c7-fresh-release-state.mjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const admission = require('./admin/checkout-admission.js');
const metrics = require('./admin/dashboard/order-metrics/metric-initialization.js');
const reconciliation = require('./admin/dashboard/order-metrics/metric-reconciliation.js');
const { certify } = require('./admin/dashboard/order-metrics/metric-certification.js');
const reviews = require('./admin/reviews/review-global-reconciliation.js');

const CONTROL_COLLECTIONS = new Set(['c7FreshPreflight', 'c7FreshRelease', 'c7FreshReleaseOperations',
  'checkoutAdmission', 'checkoutAdmissionOperations', 'orderMetricIssued',
  'orderMetricApplied', 'orderMetricGenerations', 'orderMetricControl',
  'orderMetricCertificates', 'reviewGlobalReconciliation']);
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Every root collection must be absent before first bootstrap. On a restart,
 * only known control collections may contain documents. Unexpected collections
 * fail closed; this is combined with independent new-project/no-writer proof. */
export async function assertEmptyBusiness(db, allowControl = false) {
  const collections = await db.listCollections();
  for (const collection of collections) {
    const page = await collection.limit(1).get();
    if (!page.empty && (!allowControl || allowControl === 'preflight'
      && collection.id !== 'c7FreshPreflight' || !CONTROL_COLLECTIONS.has(collection.id)))
      throw Error('C7_FRESH_BUSINESS_DATA_PRESENT');
    if (page.empty && !CONTROL_COLLECTIONS.has(collection.id))
      throw Error('C7_FRESH_UNKNOWN_COLLECTION');
    if (allowControl === 'preflight' && collection.id === 'c7FreshPreflight') {
      const receipts = await collection.limit(2).get();
      if (receipts.size !== 1 || receipts.docs[0].id !== 'current')
        throw Error('C7_FRESH_PREFLIGHT_COLLECTION_DRIFT');
    }
  }
  return collections.map((item) => item.id).sort();
}

export async function bootstrap(db, args, platform) {
  if (args.project !== FRESH_PROJECT || !platform?.digest)
    throw Error('C7_FRESH_PLATFORM_EVIDENCE_REQUIRED');
  if ((await db.doc('c7FreshRelease/current').get()).exists)
    return exactReplay(db, { ...args, nextState: 'BOOTSTRAP_VERIFIED' });
  await assertEmptyBusiness(db, 'preflight');
  return transition(db, { project: args.project, releaseSha: args.releaseSha,
    runId: args.runId, operationId: args.operationId, expectedRevision: 0,
    nextState: 'BOOTSTRAP_VERIFIED', evidenceDigest: platform.digest });
}

export async function closeAdmission(db, args) {
  const current = await inspect(db, args.releaseSha, args.runId);
  if (current.state !== 'BOOTSTRAP_VERIFIED')
    return exactReplay(db, { ...args, nextState: 'ADMISSION_CLOSED' });
  if (current.state !== 'BOOTSTRAP_VERIFIED' || current.revision !== 1)
    throw Error('C7_FRESH_CLOSE_STAGE_INVALID');
  await assertEmptyBusiness(db, true);
  const result = await admission.transition(db, {
    releaseId: `c7_${args.releaseSha.slice(0, 20)}`,
    releaseSha: args.releaseSha, operationId: args.operationId,
    state: 'CLOSED', expectedRevision: 0,
    barrierEvidence: `FRESH_PROJECT_${current.evidenceDigest}` });
  if (result.state !== 'CLOSED' || result.revision !== 1)
    throw Error('C7_FRESH_ADMISSION_UNCONFIRMED');
  return transition(db, { project: args.project, releaseSha: args.releaseSha,
    runId: args.runId, operationId: args.operationId, expectedRevision: 1,
    nextState: 'ADMISSION_CLOSED', evidenceDigest: digest({
      state: result.state, revision: result.revision }) });
}

/** Safe restart: all initializer writes use existing verified idempotent
 * operations. Do not write an unverified zero counter or delete partial state. */
export async function initializeEmptyData(db, args) {
  const current = await inspect(db, args.releaseSha, args.runId);
  if (current.state !== 'ARTIFACTS_VERIFIED')
    return exactReplay(db, { ...args, nextState: 'DATA_VERIFIED' });
  if (current.state !== 'ARTIFACTS_VERIFIED' || current.revision !== 4)
    throw Error('C7_FRESH_DATA_STAGE_INVALID');
  const gate = await admission.inspect(db);
  if (!gate || gate.state !== 'CLOSED' || gate.releaseSha !== args.releaseSha
      || gate.revision !== 1) throw Error('C7_FRESH_ADMISSION_NOT_CLOSED');
  await assertEmptyBusiness(db, true);
  await metrics.initializeEmptyLedgers(db, 'g1');
  const gen = await db.doc('orderMetricGenerations/g1').get();
  if (!gen.exists || gen.get('historyComplete') !== true) {
    const finish = await metrics.finishScan(db, 'g1', true);
    if (finish.state !== 'ACTIVE') throw Error('C7_FRESH_HISTORY_INCOMPLETE');
  }
  let state = reconciliation.fresh('g1');
  for (let page = 0; page < 12 && state.phase !== 'DONE'; page += 1)
    state = await reconciliation.step(db, state);
  if (state.phase !== 'DONE' || state.scannedOrders !== 0
      || state.scannedContributions !== 0 || state.scannedReceipts !== 0)
    throw Error('C7_FRESH_METRIC_EVIDENCE_NOT_EMPTY');
  await reconciliation.verify(db, state);
  const certified = await certify(db, { generation: 'g1' });
  if (certified.state !== 'VERIFIED_COMPLETE')
    throw Error('C7_FRESH_METRIC_CERTIFICATE_UNAVAILABLE');
  const review = await db.doc('reviewGlobalReconciliation/current').get();
  if (!review.exists) await reviews.start(db, args.runId);
  let verified = false;
  for (let page = 0; page < 12; page += 1) {
    const currentReview = await db.doc('reviewGlobalReconciliation/current').get();
    if (currentReview.get('state') === 'VERIFIED_AS_OF') {
      verified = currentReview.get('runId') === args.runId;
      break;
    }
    await reviews.step(db, args.runId);
  }
  if (!verified) throw Error('C7_FRESH_REVIEW_RECONCILIATION_INCOMPLETE');
  await assertEmptyBusiness(db, true);
  return transition(db, { project: args.project, releaseSha: args.releaseSha,
    runId: args.runId, operationId: args.operationId, expectedRevision: 4,
    nextState: 'DATA_VERIFIED',
    evidenceDigest: digest({ metricCertificate: certified.id,
      reviewRunId: args.runId, zeroOrders: true }) });
}

async function main() {
  const args = parseFreshArgs(process.argv.slice(2));
  if (!['capture-preflight', 'preflight', 'bootstrap', 'close', 'initialize-data'].includes(args.mode))
    throw Error('C7_FRESH_MODE_INVALID');
  assertFreshExecution(args);
  const operationId = process.env.C7_OPERATION_ID;
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(operationId || ''))
    throw Error('C7_FRESH_OPERATION_ID_INVALID');
  initializeApp({ projectId: args.project });
  const db = getFirestore();
  const input = { ...args, operationId };
  if (['capture-preflight', 'preflight', 'bootstrap'].includes(args.mode)) {
    if (args.mode === 'bootstrap' && (await db.doc('c7FreshRelease/current').get()).exists) {
      process.stdout.write(`${JSON.stringify(await exactReplay(db,
        { ...input, nextState: 'BOOTSTRAP_VERIFIED' }))}\n`);
      return;
    }
    if (args.mode === 'capture-preflight') {
      await assertEmptyBusiness(db);
      const platform = await collectFreshPlatform(authenticatedFreshGet(), args.releaseSha);
      process.stdout.write(`${JSON.stringify(await captureFreshPreflight(db, input,
        platform))}\n`);
      return;
    }
    const platform = await verifyFreshPreflight(db, args.releaseSha,
      authenticatedFreshGet(), authenticatedFreshArtifactGet());
    if (args.mode === 'preflight') await assertEmptyBusiness(db, 'preflight');
    if (args.mode === 'preflight') {
      process.stdout.write(`Fresh platform and empty business state verified: ${platform.digest}\n`);
      return;
    }
    process.stdout.write(`${JSON.stringify(await bootstrap(db, input, platform))}\n`);
  } else if (args.mode === 'close')
    process.stdout.write(`${JSON.stringify(await closeAdmission(db, input))}\n`);
  else process.stdout.write(`${JSON.stringify(await initializeEmptyData(db, input))}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
