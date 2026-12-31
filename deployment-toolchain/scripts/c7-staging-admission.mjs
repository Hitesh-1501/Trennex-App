import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { assertStagingIdentity, parseArgs } from './c7-staging-identity.mjs';
import { verifyTrustedAttestation } from './c7-release-attestation.mjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const admission = require('./admin/checkout-admission.js');

export function validateMode(mode) {
  if (!['preflight', 'initialize-closed', 'close', 'open'].includes(mode))
    throw Error('UNSUPPORTED_ADMISSION_MODE');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  validateMode(args.mode);
  assertStagingIdentity(args);
  initializeApp({ projectId: args.project });
  const db = getFirestore();
  const current = await admission.inspect(db);
  if (args.mode === 'preflight') {
    process.stdout.write(`${JSON.stringify({ state: current?.state ?? 'UNINITIALIZED',
      revision: current?.revision ?? 0 })}\n`);
    return;
  }
  const evidence = process.env.C7_BARRIER_EVIDENCE;
  if (!/^[A-Za-z0-9:_./-]{12,300}$/.test(evidence || ''))
    throw Error('BARRIER_EVIDENCE_REQUIRED');
  const expectedRevision = Number(process.env.C7_EXPECTED_REVISION);
  if (!Number.isSafeInteger(expectedRevision)) throw Error('ADMISSION_STATE_UNAVAILABLE');
  const state = args.mode === 'open' ? 'OPEN' : 'CLOSED';
  if (state === 'OPEN') {
    if (current?.revision !== expectedRevision)
      throw Error('ADMISSION_REVISION_CONFLICT');
    await verifyTrustedAttestation(db, args, current, 'release');
  }
  if (args.mode === 'initialize-closed' && expectedRevision !== 0)
    throw Error('ADMISSION_REVISION_CONFLICT');
  const result = await admission.transition(db, { releaseId: `c7_${args.releaseSha.slice(0,20)}`,
    releaseSha: args.releaseSha, operationId: process.env.C7_OPERATION_ID,
    state, expectedRevision, barrierEvidence: evidence });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
