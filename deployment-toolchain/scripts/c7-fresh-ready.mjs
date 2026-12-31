import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { assertFreshExecution, OPERATION_ID } from './c7-fresh-identity.mjs';
import { inspect, transition, exactReplay } from './c7-fresh-release-state.mjs';
import { collectVerifiedFreshArtifacts } from './c7-fresh-deployed.mjs';
import { assertEmptyBusiness } from './c7-fresh-bootstrap.mjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { certify } = require('./admin/dashboard/order-metrics/metric-certification.js');

export async function verifyFreshDataReadiness(db, args) {
  const gate = await db.doc('checkoutAdmission/staging').get();
  if (gate.get('state') !== 'CLOSED' || gate.get('releaseSha') !== args.releaseSha
      || gate.get('revision') !== 1)
    throw Error('C7_FRESH_ADMISSION_NOT_CLOSED');
  await assertEmptyBusiness(db, true);
  const generation = await db.doc('orderMetricGenerations/g1').get();
  if (generation.get('state') !== 'ACTIVE'
      || generation.get('historyComplete') !== true
      || generation.get('reconciliationVerified') !== true)
    throw Error('C7_FRESH_METRICS_NOT_READY');
  const certified = await certify(db, { generation: 'g1' });
  if (certified.state !== 'VERIFIED_COMPLETE')
    throw Error('C7_FRESH_METRICS_NOT_READY');
  const review = await db.doc('reviewGlobalReconciliation/current').get();
  if (review.get('state') !== 'VERIFIED_AS_OF' || review.get('runId') !== args.runId
      || review.get('products') !== 0 || review.get('scanned') !== 0)
    throw Error('C7_FRESH_REVIEWS_NOT_READY');
  return { metricCertificate: certified.id, reviewVersion: review.get('version') };
}

export async function recordFreshReady(db, args, artifactEvidence) {
  const state = await inspect(db, args.releaseSha, args.runId);
  if (state.state !== 'DATA_VERIFIED')
    return exactReplay(db, { ...args, nextState: 'READY_TO_OPEN' });
  if (state.revision !== 5) throw Error('C7_FRESH_READY_STAGE_INVALID');
  const data = await verifyFreshDataReadiness(db, args);
  if (artifactEvidence?.releaseSha !== args.releaseSha
      || artifactEvidence.runId !== args.runId
      || !/^[0-9a-f]{64}$/.test(artifactEvidence.source?.archiveDigest || '')
      || !/^[0-9a-f]{64}$/.test(artifactEvidence.iamDigest || '')
      || !/^[0-9a-f]{64}$/.test(artifactEvidence.metadataDigest || ''))
    throw Error('C7_FRESH_READY_ARTIFACT_UNVERIFIED');
  const evidenceDigest = createHash('sha256').update(JSON.stringify({
    priorDigest: state.evidenceDigest, artifactEvidence, data,
  })).digest('hex');
  return transition(db, { ...args, expectedRevision: 5,
    nextState: 'READY_TO_OPEN', evidenceDigest });
}

async function main() {
  if (process.argv.length !== 8 || process.argv[2] !== '--project'
      || process.argv[4] !== '--release-sha' || process.argv[6] !== '--run-id')
    throw Error('C7_FRESH_READY_ARGUMENTS_INVALID');
  const args = { project: process.argv[3], releaseSha: process.argv[5],
    runId: process.argv[7] };
  assertFreshExecution(args);
  const operationId = process.env.C7_OPERATION_ID;
  if (!OPERATION_ID.test(operationId || ''))
    throw Error('C7_FRESH_READY_OPERATION_INVALID');
  initializeApp({ projectId: args.project });
  const db = getFirestore();
  const evidence = await collectVerifiedFreshArtifacts(db, args);
  const result = await recordFreshReady(db, { ...args, operationId }, evidence);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
