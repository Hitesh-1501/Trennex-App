'use strict';

// Operator-only, one-product recovery. Never exported as a callable.
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { availability } = require('./inventory-model');
const { refreshProductAvailability } = require('./inventory-projection');

async function inspect(db, productId) {
  const ref = db.doc(`products/${productId}`);
  const product = await ref.get();
  if (!product.exists) throw Error('Product not found.');
  const variants = await ref.collection('variants').where('active', '==', true).limit(51).get();
  if (variants.size > 50) throw Error('Product exceeds 50 active variants.');
  const stocks = variants.empty ? [] : await db.getAll(...variants.docs.map((doc) =>
    db.doc(`inventory/${doc.id}`)));
  const expected = availability(variants.docs.map((doc) => ({ id: doc.id,
    active: true })), new Map(stocks.map((snap) => [snap.id, snap.data()])));
  return { productId, activeVariants: variants.size,
    current: product.get('availability') ?? null, expected };
}
async function main(argv) {
  const [mode, projectId, productId, confirmation] = argv;
  if (!['inspect', 'apply'].includes(mode) || projectId !== 'trennex-staging-ebbeb'
      || !/^[A-Za-z0-9_-]{1,128}$/.test(productId ?? '')
      || (mode === 'apply' && confirmation !== `RECONCILE-AVAILABILITY:${productId}`)
      || process.env.GCLOUD_PROJECT !== projectId
      || process.env.FIRESTORE_EMULATOR_HOST) throw Error('Explicit staging-only recovery preflight required.');
  initializeApp({ projectId });
  const db = getFirestore();
  const before = await inspect(db, productId);
  if (mode === 'inspect') return process.stdout.write(`${JSON.stringify(before)}\n`);
  const result = await refreshProductAvailability(db, productId);
  const after = await inspect(db, productId);
  if (result.state !== 'READY' || after.current !== after.expected) {
    throw Error('Availability did not reconcile; stop and review.');
  }
  process.stdout.write(`${JSON.stringify({ before, after })}\n`);
}
if (require.main === module) main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
module.exports = { inspect, main };
