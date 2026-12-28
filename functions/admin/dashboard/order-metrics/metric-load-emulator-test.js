'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { initializeEmptyLedgers, finishScan } = require('./metric-initialization');
const { drain } = require('./metric-processor');
const { certify } = require('./metric-certification');
const { loadMaterializedOrders } = require('./metric-dashboard');
const { utcWindow } = require('../dashboard-metrics');
const { checkContribution } = require('./metric-policy');
const { openDemoAdmission } = require('../../checkout-admission-test-helper');

async function main() {
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  assert.ok(process.env.FIREBASE_AUTH_EMULATOR_HOST);
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const auth = getAuth();
  await openDemoAdmission(db);
  await initializeEmptyLedgers(db);
  const email = `metric-load-${Date.now()}@example.test`;
  const user = await auth.createUser({ email, password: 'test-password-123' });
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`
    + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-trennex', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'test-password-123', returnSecureToken: true }),
  });
  assert.ok(response.ok);
  const token = (await response.json()).idToken;
  const fixtureCount = 6;
  const fixtures = Array.from({ length: fixtureCount }, (_, i) => i);
  await Promise.all(fixtures.map(async (i) => {
    const productId = `metric_load_product_${i}`;
    const variantId = `metric_load_variant_${i}`;
    await db.doc(`products/${productId}`).set({ status: 'ACTIVE',
      legacyId: 900000 + i, name: `Load product ${i}` });
    await db.doc(`products/${productId}/variants/${variantId}`).set({
      active: true, sku: `LOAD-${i}`, name: 'Standard', priceMinor: 1000,
      mrpMinor: 1200, attributes: {} });
    await db.doc(`inventory/${variantId}`).set({ productId, variantId,
      onHand: 2, available: 2, reserved: 0, lowStockThreshold: 1, revision: 1 });
    await db.doc(`users/${user.uid}/orderRequests/metric-load-${i}`).set({
      schemaVersion: 1, status: 'PENDING',
      items: [{ productId, variantId, quantity: 1 }], itemCount: 1,
      shippingAddress: { address: 'Private street' },
      recipient: { name: 'Private customer' }, payment: { method: 'COD' },
      createdAt: Timestamp.now() });
  }));
  const host = process.env.TRENNEX_FUNCTIONS_EMULATOR_HOST || '127.0.0.1:5001';
  const started = performance.now();
  const outcomes = await Promise.all(fixtures.map(async (i) => {
    const begin = performance.now();
    const result = await fetch(`http://${host}/demo-trennex/asia-south1/createOrder`, {
      method: 'POST', headers: { 'content-type': 'application/json',
        authorization: `Bearer ${token}` },
      body: JSON.stringify({ data: { requestId: `metric-load-${i}` } }),
      signal: AbortSignal.timeout(45_000),
    }).then((item) => item.json());
    return { id: result.result?.orderId || null,
      code: result.error?.status || null, ms: Math.round(performance.now() - begin) };
  }));
  const successes = outcomes.filter((item) => item.id);
  assert.equal(successes.length, fixtureCount,
    `Concurrent demo checkout failed: ${JSON.stringify(outcomes)}`);
  const lanes = {};
  for (const item of successes) {
    const contribution = checkContribution((await db.doc(
      `orderMetricContributions/${item.id}`).get()).data(), item.id);
    lanes[contribution.lane] = (lanes[contribution.lane] || 0) + 1;
  }
  assert.equal((await finishScan(db, undefined, true)).state, 'ACTIVE');
  const processingStarted = performance.now();
  let applied = 0; let runs = 0;
  while (runs < 10 && applied < successes.length) {
    const result = await drain(db, { max: 40 });
    assert.equal(result.failed, 0);
    applied += result.applied;
    runs += 1;
  }
  assert.equal(applied, fixtureCount, 'Metric processor left valid load contributions pending');
  const processingMs = Math.round(performance.now() - processingStarted);
  const certificate = await certify(db);
  const dashboardStarted = performance.now();
  let dashboardDocumentReads = 0;
  const measuredDb = new Proxy(db, { get(target, property) {
    if (property === 'runTransaction') return (callback, options) =>
      target.runTransaction((tx) => callback(new Proxy(tx, { get(inner, method) {
        const value = inner[method];
        if (method === 'get') return (...args) => {
          dashboardDocumentReads += 1; return value.apply(inner, args);
        };
        if (method === 'getAll') return (...args) => {
          dashboardDocumentReads += args.length; return value.apply(inner, args);
        };
        return typeof value === 'function' ? value.bind(inner) : value;
      } })), options);
    const value = target[property];
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const dashboard = await loadMaterializedOrders(measuredDb,
    utcWindow(Date.now(), 7), []);
  const dashboardMs = Math.round(performance.now() - dashboardStarted);
  assert.equal(certificate.state, 'VERIFIED_COMPLETE');
  assert.equal(dashboard.totalPlacedOrders, successes.length);
  assert.equal(dashboard.placedOrderValue.minor, successes.length * 1000);
  console.log('C7.2.5 local checkout load', JSON.stringify({
    attempted: fixtureCount, succeeded: successes.length,
    failed: fixtureCount - successes.length,
    failureCodes: outcomes.filter((item) => item.code).map((item) => item.code),
    wallMs: Math.round(performance.now() - started),
    checkoutMs: outcomes.map((item) => item.ms), lanes,
    processingRuns: runs, processingMs, dashboardMs, dashboardDocumentReads,
    observedTransactionRetries: 'not exposed by callable API',
  }));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
