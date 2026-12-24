'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const api = require('./order-callables');

async function main() {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required.');
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const uid = `orders-admin-${randomUUID().slice(0, 8)}`;
  const auth = { verifyIdToken: async () => ({ uid, trennexRole: 'admin' }),
    getUser: async () => ({ disabled: false, customClaims: { trennexRole: 'admin' } }) };
  const request = (data) => ({ data, auth: { uid, token: { trennexRole: 'admin' } },
    rawRequest: { headers: { authorization: 'Bearer emulator-token' } } });
  const services = { db, auth, cursorSecret: 'emulator-only-order-cursor-key-over-thirty-two-bytes' };
  const grantRef = db.doc(`adminRoleGrants/${uid}`);
  await grantRef.set({ targetUid: uid, active: true, operationState: 'SUCCEEDED',
    version: 1, scopes: ['orders'] });
  const stamp = Timestamp.fromDate(new Date('2026-12-17T12:00:00Z'));
  const base = { schemaVersion: 1, orderNumber: 'TNX-TEST', userId: 'customer-test',
    status: 'CONFIRMED', currency: 'INR', subtotalMinor: 189900, discountMinor: 160000,
    shippingMinor: 0, taxMinor: 0, totalMinor: 189900,
    payment: { method: 'COD' }, itemCount: 1, placedAt: stamp, updatedAt: stamp,
    shippingAddress: { address: 'Private address', latitude: 11, longitude: 22 },
    recipient: { name: 'Private person', phone: '0000000000' } };
  const prefix = `ord_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const refs = [];
  for (let i = 0; i < 27; i += 1) {
    const ref = db.doc(`orders/${prefix}_${String(i).padStart(2, '0')}`);
    refs.push(ref);
    await ref.set({ ...base, orderNumber: `TNX-${i}` });
  }
  const first = await api.listAdminOrders(request({ placedFrom: '2026-12-17T00:00:00Z',
    placedBefore: '2026-12-18T00:00:00Z' }), services);
  assert.equal(first.schemaVersion, 1);
  assert.equal(first.result.items.length, 25);
  assert.ok(first.result.nextCursor);
  assert.equal(first.result.items.some((item) => JSON.stringify(item).includes('Private')), false);
  const second = await api.listAdminOrders(request({ placedFrom: '2026-12-17T00:00:00Z',
    placedBefore: '2026-12-18T00:00:00Z', cursor: first.result.nextCursor }), services);
  assert.equal(second.result.items.length, 2);
  assert.equal(second.result.nextCursor, null);
  assert.deepEqual([...first.result.items, ...second.result.items].map((item) => item.id),
    [...refs].map((ref) => ref.id).sort().reverse());
  const packed = await api.listAdminOrders(request({ status: 'PACKED' }), services);
  assert.equal(packed.result.items.length, 0);
  const combined = await api.listAdminOrders(request({ status: 'CONFIRMED',
    placedFrom: '2026-12-17T00:00:00Z', placedBefore: '2026-12-18T00:00:00Z',
    limit: 2 }), services);
  assert.equal(combined.result.items.length, 2);
  assert.ok(combined.result.nextCursor);
  const unfiltered = await api.listAdminOrders(request({ limit: 1 }), services);
  assert.equal(unfiltered.result.items.length, 1);
  await db.doc(`users/customer-test/orders/${prefix}_legacy`).set({ status: 'CONFIRMED' });
  await assert.rejects(api.getAdminOrder(request({ orderId: `${prefix}_legacy` }), services),
    { code: 'not-found' });
  const target = refs[0];
  await target.collection('items').doc('1').set({ productId: 'prd_a', variantId: 'var_a',
    sku: 'SKU-A', name: 'Saree', quantity: 1, unitPriceMinor: 189900,
    unitMrpMinor: 349900, discountMinor: 160000, lineTotalMinor: 189900 });
  const detail = await api.getAdminOrder(request({ orderId: target.id }), services);
  assert.deepEqual(detail.result.allowedActions, ['MARK_PACKED', 'CANCEL_ORDER']);
  assert.equal(detail.result.order.shippingAddress.address, 'Private address');
  assert.equal(JSON.stringify(detail.result).includes('latitude'), false);
  const empty = await api.listAdminOrderEvents(request({ orderId: target.id }), services);
  assert.deepEqual(empty.result, { events: [], nextCursor: null });
  for (let i = 1; i <= 3; i += 1) {
    await target.collection('events').doc(`evt_${i}`).set({ schemaVersion: 1,
      orderId: target.id, sequence: i, type: 'PACKED', summaryCode: 'ORDER_PACKED',
      occurredAt: stamp });
  }
  const timeline = await api.listAdminOrderEvents(request({ orderId: target.id, limit: 2 }), services);
  assert.deepEqual(timeline.result.events.map((item) => item.sequence), [3, 2]);
  const timelineNext = await api.listAdminOrderEvents(request({ orderId: target.id,
    limit: 2, cursor: timeline.result.nextCursor }), services);
  assert.deepEqual(timelineNext.result.events.map((item) => item.sequence), [1]);
  await target.collection('events').doc('evt_4').set({ schemaVersion: 1,
    orderId: target.id, sequence: 4, type: 'PACKED', summaryCode: 'ORDER_PACKED',
    occurredAt: stamp, actorUid: uid });
  await assert.rejects(api.listAdminOrderEvents(request({ orderId: target.id }), services),
    { code: 'failed-precondition' });
  await db.doc(`orders/${prefix}_malformed`).set({ ...base, schemaVersion: 99 });
  await assert.rejects(api.listAdminOrders(request({ limit: 25 }), services),
    { code: 'failed-precondition' });
  await grantRef.update({ version: 2 });
  await assert.rejects(api.listAdminOrders(request({ placedFrom: '2026-12-17T00:00:00Z',
    placedBefore: '2026-12-18T00:00:00Z', cursor: first.result.nextCursor }), services),
  { code: 'permission-denied' });
  await grantRef.update({ active: false });
  await assert.rejects(api.getAdminOrder(request({ orderId: target.id }), services),
    { code: 'permission-denied' });
  const after = await target.get();
  assert.equal(after.get('status'), 'CONFIRMED');
  assert.equal(after.get('revision'), undefined);
  console.log('C7.2.1 order emulator reads: passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
