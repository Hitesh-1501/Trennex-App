import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { assertFreshExecution, parseFreshArgs } from './c7-fresh-identity.mjs';
import { inspect, transition, exactReplay } from './c7-fresh-release-state.mjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

/** A workflow-controlled receipt for a successful deploy command. This is not
 * independent deployed-artifact verification and cannot advance readiness. */
export async function recordDeployReceipt(db, args) {
  const current = await inspect(db, args.releaseSha, args.runId);
  if (current.state !== 'ADMISSION_CLOSED')
    return exactReplay(db, { ...args, nextState: 'ARTIFACTS_DEPLOYED' });
  const gate = await db.doc('checkoutAdmission/staging').get();
  if (current.revision !== 2 || gate.get('state') !== 'CLOSED'
      || gate.get('releaseSha') !== args.releaseSha)
    throw Error('C7_FRESH_DEPLOY_RECEIPT_DENIED');
  const evidenceDigest = createHash('sha256').update(JSON.stringify({
    releaseSha: args.releaseSha, runId: args.runId,
    priorDigest: current.evidenceDigest, command: 'firebase-deploy-completed',
  })).digest('hex');
  return transition(db, { ...args, expectedRevision: 2,
    nextState: 'ARTIFACTS_DEPLOYED', evidenceDigest });
}

async function main() {
  const args = parseFreshArgs(process.argv.slice(2));
  if (args.mode !== 'record-deploy') throw Error('C7_FRESH_DEPLOY_MODE_INVALID');
  assertFreshExecution(args);
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(process.env.C7_OPERATION_ID || ''))
    throw Error('C7_FRESH_DEPLOY_OPERATION_INVALID');
  initializeApp({ projectId: args.project });
  const result = await recordDeployReceipt(getFirestore(), {
    ...args, operationId: process.env.C7_OPERATION_ID });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
