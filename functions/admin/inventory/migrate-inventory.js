'use strict';

const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { inspectPage, backfillPage } = require('./inventory-migration');

async function main(argv) {
  const [mode, projectId, argument] = argv;
  const confirmation = mode === 'apply' ? argument : '';
  const cursor = mode === 'apply' ? '' : argument ?? '';
  if (argv.length < 2 || argv.length > 3
      || !['inspect', 'dry-run', 'apply'].includes(mode)
      || !['demo-trennex', 'trennex-staging-ebbeb'].includes(projectId)
      || (mode === 'apply' && confirmation !== `BACKFILL-INVENTORY-REVISION:${projectId}`)) {
    throw new Error('Usage: node migrate-inventory.js inspect|dry-run|apply demo-trennex|trennex-staging-ebbeb [cursor|BACKFILL-INVENTORY-REVISION:<project>]');
  }
  if (projectId === 'trennex-staging-ebbeb') {
    const targets = [process.env.GCLOUD_PROJECT, process.env.GOOGLE_CLOUD_PROJECT]
      .filter(Boolean);
    if (!targets.length || targets.some((target) => target !== projectId)) {
      throw new Error('Staging project environment must be verified before migration.');
    }
  }
  if (projectId === 'demo-trennex' && !process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Demo project requires a Firestore emulator.');
  }
  initializeApp({ projectId });
  const db = getFirestore();
  const result = mode === 'inspect' ? await inspectPage(db, cursor)
    : await backfillPage(db, { projectId, apply: mode === 'apply',
      confirmation: confirmation ?? '', inspectCursor: cursor });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.issues.length) process.exitCode = 1;
}
if (require.main === module) main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
module.exports = { main };
