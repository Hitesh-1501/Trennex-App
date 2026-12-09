'use strict';

const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { page, verifyAll } = require('./legacy-media-backfill');
const { inspectLegacy, SOURCES } = require('./legacy-media-inspect');

async function main(argv) {
  const [mode, projectId, manifestPath, manifestSha, confirmation, positionJson] = argv;
  if (!['inspect', 'dry-run', 'apply', 'verify'].includes(mode)
      || !['demo-trennex', 'trennex-staging-ebbeb'].includes(projectId)
      || !manifestPath
      || (mode === 'inspect' ? !SOURCES.includes(manifestPath)
        : !/^[a-f0-9]{64}$/.test(manifestSha ?? ''))
      || (mode === 'apply' && confirmation !== `BACKFILL-LEGACY-MEDIA:${projectId}`)) {
    throw Error('Usage: inspect PROJECT SOURCE [CURSOR] | dry-run|verify PROJECT MANIFEST.json SHA256 [POSITION_JSON] | apply PROJECT MANIFEST.json SHA256 BACKFILL-LEGACY-MEDIA:PROJECT');
  }
  if (projectId === 'demo-trennex' && (!process.env.FIRESTORE_EMULATOR_HOST
      || !process.env.FIREBASE_STORAGE_EMULATOR_HOST)) {
    throw Error('Demo project requires Firestore and Storage emulators.');
  }
  if (projectId === 'trennex-staging-ebbeb' && (process.env.FIRESTORE_EMULATOR_HOST
      || process.env.FIREBASE_STORAGE_EMULATOR_HOST
      || process.env.GCLOUD_PROJECT !== projectId
      || (process.env.GOOGLE_CLOUD_PROJECT
        && process.env.GOOGLE_CLOUD_PROJECT !== projectId))) {
    throw Error('Staging project environment mismatch or emulator override.');
  }
  initializeApp({ projectId, storageBucket: `${projectId}.firebasestorage.app` });
  if (mode === 'inspect') {
    const result = await inspectLegacy(getFirestore(), getStorage().bucket(), {
      source: manifestPath, cursor: manifestSha ?? null });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  const bytes = readFileSync(manifestPath);
  if (createHash('sha256').update(bytes).digest('hex') !== manifestSha) {
    throw Error('Reviewed manifest SHA-256 mismatch.');
  }
  const manifest = JSON.parse(bytes);
  const position = (mode === 'dry-run' ? confirmation : positionJson)
    ? JSON.parse(mode === 'dry-run' ? confirmation : positionJson) : null;
  if (mode === 'apply' && position) throw Error('Apply resumes only from the trusted checkpoint.');
  const result = mode === 'verify'
    ? await verifyAll(getFirestore(), getStorage().bucket(), { projectId, manifest })
    : await page(getFirestore(), getStorage().bucket(), { projectId,
      manifest, position, apply: mode === 'apply', confirmation });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.mode === 'HELD' || result.blocked?.length || result.unmatched?.length
      || result.issues?.length) process.exitCode = 1;
}
if (require.main === module) main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
module.exports = { main };
