'use strict';

const host = process.env.FIRESTORE_EMULATOR_HOST;
if (process.env.GCLOUD_PROJECT !== 'demo-trennex'
    || !host || !/^(127\.0\.0\.1|localhost|\[::1\]):\d{2,5}$/.test(host)
    || process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_PROJECT_ID !== 'demo-trennex') {
  throw new Error('Exact demo-trennex Firestore emulator configuration required.');
}
delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
delete process.env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE;

const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { mkdirSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { initializeEmptyLedgers, scanPage, finishScan,
  beginRebuild, activateRebuild } = require('./metric-initialization');
const { drain } = require('./metric-processor');
const { certify } = require('./metric-certification');
const reconciliation = require('./metric-reconciliation');

initializeApp({ projectId: 'demo-trennex' });
const db = getFirestore();
async function main() {
  const command = process.argv[2];
  const generation = process.argv[3] || 'g1';
  if (!/^g[1-9][0-9]{0,5}$/.test(generation)) throw new Error('Invalid generation.');
  if (command === 'init') return initializeEmptyLedgers(db, generation);
  if (command === 'scan') return scanPage(db, generation);
  if (command === 'finish') return finishScan(db, generation,
    process.argv.includes('--writer-barrier-verified'));
  if (command === 'drain') return drain(db, { generation });
  if (command === 'certify') return certify(db, { generation });
  if (command === 'rebuild') return beginRebuild(db, generation);
  if (command === 'activate') return activateRebuild(db, generation);
  if (command === 'reconcile' || command === 'reconcile-verify') {
    const dir = path.resolve(__dirname, '..', '..', '..', '.local-metrics');
    const file = path.join(dir, `reconcile-${generation}.json`);
    if (command === 'reconcile') {
      let state = existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8')) : reconciliation.fresh(generation);
      for (let page = 0; page < 10 && state.phase !== 'DONE'; page += 1) {
        state = await reconciliation.step(db, state);
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, JSON.stringify(state));
      }
      return { phase: state.phase, scannedOrders: state.scannedOrders,
        scannedContributions: state.scannedContributions, issues: state.issues };
    }
    if (!existsSync(file)) throw new Error('No completed reconciliation checkpoint.');
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (state.phase !== 'DONE' || state.generation !== generation
        || Object.keys(state.issues).length !== 0)
      throw new Error('Reconciliation has unresolved findings.');
    return reconciliation.verify(db, state);
  }
  throw new Error('Choose init, scan, finish, drain, certify, rebuild, activate or reconcile.');
}
main().then((result) => {
  process.stdout.write(`${JSON.stringify(result ?? { state: 'INITIALIZED' })}\n`);
  process.exitCode = 0;
}).catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
