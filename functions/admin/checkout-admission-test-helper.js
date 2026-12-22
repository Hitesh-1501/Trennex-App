'use strict';

async function openDemoAdmission(db) {
  if (process.env.GCLOUD_PROJECT !== 'demo-trennex'
      || !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || ''))
    throw new Error('DEMO_EMULATOR_ONLY');
  await db.doc('checkoutAdmission/staging').set({ schemaVersion: 1, state: 'OPEN',
    releaseId: 'demo_test_release', releaseSha: 'a'.repeat(40), revision: 1 });
}

module.exports = { openDemoAdmission };
