import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { assertFreshExecution, OPERATION_ID, FRESH_PROJECT }
  from './c7-fresh-identity.mjs';
import { inspect, transition, exactReplay } from './c7-fresh-release-state.mjs';
import { verifyFreshDataReadiness } from './c7-fresh-ready.mjs';
import { collectVerifiedFreshArtifacts } from './c7-fresh-deployed.mjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const admission = require('./admin/checkout-admission.js');

/** The only live caller uses the independent collector. Injection is reserved
 * for the demo-trennex emulator harness and is never read from operator JSON. */
export async function openFreshCheckout(db, args, collectEvidence) {
  if (args.project !== FRESH_PROJECT || !OPERATION_ID.test(args.operationId || ''))
    throw Error('C7_FRESH_OPEN_IDENTITY_INVALID');
  const current = await inspect(db, args.releaseSha, args.runId);
  if (current.state !== 'READY_TO_OPEN')
    return exactReplay(db, { ...args, nextState: 'OPEN' });
  if (current.revision !== 6) throw Error('C7_FRESH_OPEN_STAGE_INVALID');
  const barrierEvidence = `FRESH_READY_${current.evidenceDigest}`;
  const gate = await admission.inspect(db);
  if (!gate || gate.releaseSha !== args.releaseSha
      || gate.releaseId !== `c7_${args.releaseSha.slice(0, 20)}`)
    throw Error('C7_FRESH_OPEN_ADMISSION_CONFLICT');
  if (gate.state === 'CLOSED' && gate.revision === 1) {
    await verifyFreshDataReadiness(db, args);
    const evidence = await collectEvidence(db, args);
    if (evidence?.releaseSha !== args.releaseSha
        || evidence.runId !== args.runId
        || !/^[0-9a-f]{64}$/.test(evidence.source?.archiveDigest || '')
        || !/^[0-9a-f]{64}$/.test(evidence.iamDigest || '')
        || !/^[0-9a-f]{64}$/.test(evidence.metadataDigest || ''))
      throw Error('C7_FRESH_OPEN_ARTIFACT_UNVERIFIED');
  } else if (gate.state !== 'OPEN' || gate.revision !== 2)
    throw Error('C7_FRESH_OPEN_ADMISSION_CONFLICT');
  const opened = await admission.transition(db, {
    releaseId: gate.releaseId, releaseSha: args.releaseSha,
    operationId: args.operationId, state: 'OPEN', expectedRevision: 1,
    barrierEvidence,
  });
  if (opened.state !== 'OPEN' || opened.revision !== 2)
    throw Error('C7_FRESH_OPEN_UNCONFIRMED');
  const evidenceDigest = createHash('sha256').update(JSON.stringify({
    priorDigest: current.evidenceDigest, gateState: opened.state,
    gateRevision: opened.revision, operationId: args.operationId,
  })).digest('hex');
  return transition(db, { ...args, expectedRevision: 6,
    nextState: 'OPEN', evidenceDigest });
}

async function main() {
  if (process.argv.length !== 8 || process.argv[2] !== '--project'
      || process.argv[4] !== '--release-sha' || process.argv[6] !== '--run-id')
    throw Error('C7_FRESH_OPEN_ARGUMENTS_INVALID');
  const args = { project: process.argv[3], releaseSha: process.argv[5],
    runId: process.argv[7], operationId: process.env.C7_OPERATION_ID };
  assertFreshExecution(args);
  if (!OPERATION_ID.test(args.operationId || ''))
    throw Error('C7_FRESH_OPEN_OPERATION_INVALID');
  initializeApp({ projectId: args.project });
  const result = await openFreshCheckout(getFirestore(), args, collectVerifiedFreshArtifacts);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
