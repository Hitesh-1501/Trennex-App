'use strict';

const assert = require('node:assert/strict');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { openDemoAdmission } = require('./checkout-admission-test-helper');
const admission = require('./checkout-admission');

if (process.env.GCLOUD_PROJECT !== 'demo-trennex'
    || !/^(127\.0\.0\.1|localhost):8080$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')
    || process.env.GOOGLE_APPLICATION_CREDENTIALS)
  throw Error('DEMO_EMULATOR_ONLY');

async function main() {
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  await openDemoAdmission(db);
  const order = db.doc('orders/admission_race_order');
  const checkout = db.runTransaction(async (tx) => {
    const revision = await admission.requireOpen(tx, db);
    tx.create(order, { admissionRevision: revision });
  });
  const close = admission.transition(db, { releaseId: 'demo_test_release',
    releaseSha: 'a'.repeat(40), operationId: 'close_race_01',
    state: 'CLOSED', expectedRevision: 1,
    barrierEvidence: 'local_race_evidence' });
  const [checkoutResult, closeResult] = await Promise.allSettled([checkout, close]);
  assert.equal(closeResult.status, 'fulfilled');
  const closed = await db.doc(admission.REF).get();
  assert.equal(closed.get('state'), 'CLOSED');
  assert.equal(closed.get('revision'), 2);
  const created = await order.get();
  if (checkoutResult.status === 'fulfilled') {
    assert.equal(created.exists, true);
    assert.equal(created.get('admissionRevision'), 1);
    assert.ok(created.updateTime.toMillis() <= closed.updateTime.toMillis());
  } else {
    assert.match(checkoutResult.reason.message, /CHECKOUT_ADMISSION_CLOSED/);
    assert.equal(created.exists, false);
  }
  await assert.rejects(db.runTransaction(async (tx) => {
    await admission.requireOpen(tx, db);
    tx.create(db.doc('orders/after_close'), {});
  }), /CHECKOUT_ADMISSION_CLOSED/);
  assert.equal((await db.doc('orders/after_close').get()).exists, false);
  console.log('C7.8 checkout admission gate/checkout transaction race passed.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
