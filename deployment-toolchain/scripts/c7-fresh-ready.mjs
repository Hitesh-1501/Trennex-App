import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { assertFreshExecution } from './c7-fresh-identity.mjs';
import { inspect } from './c7-fresh-release-state.mjs';
import { requireFreshProvenance } from './c7-fresh-deployed.mjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

async function main() {
  if (process.argv.length !== 8 || process.argv[2] !== '--project'
      || process.argv[4] !== '--release-sha' || process.argv[6] !== '--run-id')
    throw Error('C7_FRESH_READY_ARGUMENTS_INVALID');
  const args = { project: process.argv[3], releaseSha: process.argv[5],
    runId: process.argv[7] };
  assertFreshExecution(args);
  initializeApp({ projectId: args.project });
  const db = getFirestore();
  const state = await inspect(db, args.releaseSha, args.runId);
  if (state.state !== 'DATA_VERIFIED') throw Error('C7_FRESH_DATA_NOT_VERIFIED');
  const gate = await db.doc('checkoutAdmission/staging').get();
  if (gate.get('state') !== 'CLOSED' || gate.get('releaseSha') !== args.releaseSha)
    throw Error('C7_FRESH_ADMISSION_NOT_CLOSED');
  requireFreshProvenance({ sourceContentVerified: false,
    effectiveIamVerified: false, rulesVerified: false,
    schedulerVerified: false, secretVerified: false });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
