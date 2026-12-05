'use strict';

const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { inventory, backfill } = require('./catalog-migration');

function argumentsFor(argv, env) {
  const pairs = argv.map((arg) => {
    const match = /^--(mode|project|confirm|owner-approved)=([^=]+)$/.exec(arg);
    if (!match) throw Error('Use only --mode, --project, --confirm and --owner-approved.');
    return [match[1], match[2]];
  });
  if (new Set(pairs.map(([key]) => key)).size !== pairs.length) throw Error('Duplicate option.');
  const options = Object.fromEntries(pairs);
  if (!['inspect', 'dry-run', 'backfill'].includes(options.mode)
      || !['demo-trennex', 'trennex-staging-ebbeb'].includes(options.project)
      || options.confirm !== options.project || env.GCLOUD_PROJECT !== options.project) {
    throw Error('Explicit supported project, matching confirmation and GCLOUD_PROJECT are required.');
  }
  const emulator = Boolean(env.FIRESTORE_EMULATOR_HOST);
  if (options.project === 'demo-trennex' && !emulator) throw Error('Demo migration requires Firestore emulator.');
  if (options.project === 'trennex-staging-ebbeb' && emulator) throw Error('Do not mix staging with emulator.');
  if (options.project === 'trennex-staging-ebbeb' && !env.GOOGLE_APPLICATION_CREDENTIALS) {
    throw Error('Staging requires approved service credentials.');
  }
  if (options.project === 'trennex-staging-ebbeb'
      && options['owner-approved'] !== 'yes') {
    throw Error('Staging migration requires separate owner approval and --owner-approved=yes.');
  }
  if (options['owner-approved'] !== undefined && options['owner-approved'] !== 'yes') {
    throw Error('Invalid owner approval flag.');
  }
  return options;
}

async function main() {
  const options = argumentsFor(process.argv.slice(2), process.env);
  initializeApp({ projectId: options.project,
    ...(options.project === 'trennex-staging-ebbeb' ? { credential: applicationDefault() } : {}) });
  const db = getFirestore();
  const { report, records } = await inventory(db);
  console.log(JSON.stringify({ project: options.project, mode: options.mode, ...report }, null, 2));
  if (options.mode !== 'backfill') return;
  await backfill(db, records, report);
  console.log(`Catalog backfill completed for ${options.project}.`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Catalog migration failed:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { argumentsFor };
