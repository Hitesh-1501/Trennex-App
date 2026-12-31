'use strict';

// Synthetic identities for the normal Web and Android applications. Run only
// with already-running local demo-trennex Auth and Firestore emulators.
const localHost = /^(127\.0\.0\.1|localhost):[0-9]{2,5}$/;
if (process.env.GCLOUD_PROJECT !== 'demo-trennex'
    || (process.env.GOOGLE_CLOUD_PROJECT
      && process.env.GOOGLE_CLOUD_PROJECT !== 'demo-trennex')
    || !localHost.test(process.env.FIRESTORE_EMULATOR_HOST || '')
    || !localHost.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || '')
    || process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  throw new Error('DEMO_EMULATORS_REQUIRED');
}

const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { initializeEmptyLedgers, finishScan } = require('../dashboard/order-metrics/metric-initialization');
const { certify } = require('../dashboard/order-metrics/metric-certification');

async function upsertUser(auth, email) {
  try { return await auth.getUserByEmail(email); }
  catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    return auth.createUser({ email, password: 'demo-local-password-123' });
  }
}

async function main() {
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const auth = getAuth();
  if (!(await db.collection('orders').limit(1).get()).empty)
    throw new Error('DEMO_FIXTURE_REQUIRES_EMPTY_ORDERS');
  const admin = await upsertUser(auth, 'demo-admin@example.test');
  await upsertUser(auth, 'demo-customer@example.test');
  await auth.setCustomUserClaims(admin.uid, { trennexRole: 'admin' });
  await db.doc(`adminRoleGrants/${admin.uid}`).set({ targetUid: admin.uid,
    active: true, operationState: 'SUCCEEDED', version: 1,
    scopes: ['catalog', 'inventory', 'orders', 'reviews', 'promotions', 'media', 'audit'] });
  await initializeEmptyLedgers(db);
  const generation = await db.doc('orderMetricGenerations/g1').get();
  if (generation.get('state') === 'INITIALIZING') {
    const scan = await finishScan(db, 'g1', true);
    if (scan.state !== 'ACTIVE') throw new Error('DEMO_EMPTY_METRIC_INITIALIZATION_FAILED');
  }
  const result = await certify(db);
  if (!['VERIFIED_COMPLETE', 'THROTTLED'].includes(result.state))
    throw new Error('DEMO_EMPTY_METRIC_CERTIFICATION_FAILED');
  await require('../checkout-admission-test-helper').openDemoAdmission(db);
  process.stdout.write('Demo fixture ready. Admin: demo-admin@example.test; '
    + 'customer: demo-customer@example.test; password: demo-local-password-123\n');
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
