import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { assertStagingIdentity, parseArgs } from './c7-staging-identity.mjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const admission = require('./admin/checkout-admission.js');
const reconciliation = require('./admin/reviews/review-reconciliation.js');

export function validateRequest(args, productId) {
  if (!['start', 'step'].includes(args.mode)
      || !/^[A-Za-z0-9_-]{1,128}$/.test(productId || ''))
    throw Error('INVALID_REVIEW_RECONCILIATION_REQUEST');
}

export function validateBarrier(gate, attestation, args) {
  if (!gate || gate.state !== 'CLOSED' || gate.releaseSha !== args.releaseSha
      || !Number.isSafeInteger(gate.revision) || gate.revision < 1
      || !attestation.exists || attestation.get('schemaVersion') !== 1
      || attestation.get('project') !== args.project
      || attestation.get('releaseSha') !== args.releaseSha
      || attestation.get('gateRevision') !== gate.revision
      || attestation.get('verified') !== true)
    throw Error('VERIFIED_BARRIER_ATTESTATION_REQUIRED');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const productId = process.env.C7_REVIEW_PRODUCT_ID;
  validateRequest(args, productId);
  assertStagingIdentity(args);
  initializeApp({ projectId: args.project });
  const db = getFirestore();
  const gate = await admission.inspect(db);
  const attestation = await db.doc(`c7BarrierAttestations/${args.releaseSha}`).get();
  validateBarrier(gate, attestation, args);
  const result = args.mode === 'start'
    ? await reconciliation.start(db, productId, args.runId)
    : await reconciliation.step(db, productId, args.runId);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
