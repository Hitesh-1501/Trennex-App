'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const api = require('./order-callables');
const recovery = require('./order-recovery');

async function main() {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  assert.equal(process.env.GCLOUD_PROJECT, 'demo-trennex');
  initializeApp({ projectId: 'demo-trennex' });
  const db = getFirestore();
  const prefix = randomUUID().replaceAll('-', '').slice(0, 12);
  const actors = [`orderAdmin${prefix}a`, `orderAdmin${prefix}b`];
  for (const uid of actors) await db.doc(`adminRoleGrants/${uid}`).set({
    targetUid: uid, active: true, operationState: 'SUCCEEDED', version: 1,
    scopes: ['orders'] });
  const auth = { verifyIdToken: async (token) => ({ uid: token, trennexRole: 'admin' }),
    getUser: async () => ({ disabled: false, customClaims: { trennexRole: 'admin' } }) };
  const request = (uid, data) => ({ data, auth: { uid, token: { trennexRole: 'admin' } },
    rawRequest: { headers: { authorization: `Bearer ${uid}` } } });
  const services = { db, auth, cursorSecret: 'emulator-only-order-cursor-key-over-thirty-two-bytes' };
  const stamp = Timestamp.fromDate(new Date('2026-12-17T12:00:00Z'));
  const base = { schemaVersion: 1, orderNumber: `TNX-${prefix.toUpperCase()}`,
    userId: `customer${prefix}`, status: 'CONFIRMED', currency: 'INR',
    subtotalMinor: 189900, discountMinor: 160000, shippingMinor: 0, taxMinor: 0,
    totalMinor: 189900, payment: { method: 'COD' }, itemCount: 1,
    placedAt: stamp, updatedAt: stamp,
    shippingAddress: { address: 'Private street' },
    recipient: { name: 'Private customer' } };
  const line = { productId: `prd_${prefix}`, variantId: `var_${prefix}`,
    sku: 'SKU-A', name: 'Saree', quantity: 1, unitPriceMinor: 189900,
    unitMrpMinor: 349900, discountMinor: 160000, lineTotalMinor: 189900 };
  async function order(suffix, overrides = {}, item = line) {
    const ref = db.doc(`orders/ord_${prefix}_${suffix}`);
    await ref.set({ ...base, ...overrides });
    if (item) await ref.collection('items').doc('1').set(item);
    return ref;
  }
  const op = (suffix) => `order-op-${prefix}-${suffix}`;
  const input = (ref, operationId) => ({ orderId: ref.id, action: 'MARK_PACKED',
    expectedRevision: 0, operationId });
  const run = (uid, data) => api.transitionAdminOrder(request(uid, data), services);
  const reconcile = (uid, operationId) => api.reconcileAdminOrderOperation(
    request(uid, { operationId }), services);
  const first = await order('v1');
  const initial = (await first.get()).data();
  const key = op('v1');
  const packed = await run(actors[0], input(first, key));
  assert.equal(packed.result.revision, 1);
  assert.equal(packed.result.status, 'PACKED');
  assert.deepEqual((await run(actors[0], input(first, key))).result, packed.result);
  assert.deepEqual((await reconcile(actors[0], key)).result,
    { state: 'COMMITTED', result: packed.result });
  const after = (await first.get()).data();
  for (const field of ['subtotalMinor', 'discountMinor', 'shippingMinor', 'taxMinor',
    'totalMinor', 'payment', 'shippingAddress', 'recipient', 'itemCount', 'placedAt']) {
    assert.deepEqual(after[field], initial[field]);
  }
  assert.equal(after.lastEventId, packed.result.eventId);
  assert.equal((await first.collection('events').get()).size, 1);
  assert.equal((await db.doc(`adminAuditLogs/${key}`).get()).exists, true);
  assert.equal((await db.doc(`orderOperationResults/${key}`).get()).exists, true);
  const savedEvent = (await first.collection('events').doc(packed.result.eventId).get()).data();
  assert.deepEqual(Object.keys(savedEvent).sort(),
    ['schemaVersion', 'orderId', 'sequence', 'type', 'summaryCode', 'occurredAt'].sort());
  assert.ok(savedEvent.occurredAt instanceof Timestamp);
  const detail = await api.getAdminOrder(request(actors[0], { orderId: first.id }), services);
  assert.equal(detail.result.order.status, 'PACKED');
  assert.deepEqual(detail.result.allowedActions, ['MARK_SHIPPED', 'CANCEL_ORDER']);
  const listed = await api.listAdminOrders(request(actors[0], { status: 'PACKED' }), services);
  assert.ok(listed.result.items.some((entry) => entry.id === first.id && entry.revision === 1));
  const timeline = await api.listAdminOrderEvents(request(actors[0],
    { orderId: first.id }), services);
  assert.equal(timeline.result.events[0].sequence, 1);
  assert.equal(JSON.stringify(timeline).includes(actors[0]), false);
  await assert.rejects(run(actors[0], input(first, op('second'))),
    { code: 'aborted' });
  await assert.rejects(run(actors[0], { ...input(first, key), expectedRevision: 1 }),
    { code: 'already-exists' });
  await assert.rejects(run(actors[1], input(first, key)),
    { code: 'permission-denied' });
  await assert.rejects(run(actors[0], { orderId: first.id,
    action: 'MARK_DELIVERED', expectedRevision: 1,
    operationId: op('early-delivery') }), { code: 'failed-precondition' });
  const progression = [
    ['MARK_SHIPPED', 'SHIPPED', 'MARK_IN_TRANSIT'],
    ['MARK_IN_TRANSIT', 'IN_TRANSIT', 'MARK_OUT_FOR_DELIVERY'],
    ['MARK_OUT_FOR_DELIVERY', 'OUT_FOR_DELIVERY', 'MARK_DELIVERED'],
    ['MARK_DELIVERED', 'DELIVERED', null],
  ];
  for (let index = 0; index < progression.length; index += 1) {
    const [action, status, next] = progression[index];
    const operationId = op(`progress-${index}`);
    const transitionInput = { orderId: first.id, action,
      expectedRevision: index + 1, operationId };
    const committed = await run(actors[0], transitionInput);
    assert.equal(committed.result.status, status);
    assert.equal(committed.result.revision, index + 2);
    assert.deepEqual((await run(actors[0], transitionInput)).result, committed.result);
    assert.deepEqual((await reconcile(actors[0], operationId)).result,
      { state: 'COMMITTED', result: committed.result });
    const current = (await first.get()).data();
    assert.equal(current.status, status);
    assert.equal(current.shipment?.simulated, true);
    assert.match(current.shipment?.reference, /^SIM-[A-F0-9]{16}$/);
    assert.equal(current.shipment?.status, status);
    assert.ok(current.shipment?.dispatchedAt instanceof Timestamp);
    assert.equal(current.shipment?.deliveredAt instanceof Timestamp,
      status === 'DELIVERED');
    for (const field of ['subtotalMinor', 'discountMinor', 'shippingMinor',
      'taxMinor', 'totalMinor', 'payment', 'shippingAddress', 'recipient',
      'itemCount', 'placedAt']) assert.deepEqual(current[field], initial[field]);
    assert.equal((await first.collection('events').get()).size, index + 2);
    assert.equal((await db.doc(`adminAuditLogs/${operationId}`).get()).exists, true);
    assert.deepEqual((await api.getAdminOrder(request(actors[0],
      { orderId: first.id }), services)).result.allowedActions,
    next ? [next] : []);
  }
  const finalTimeline = await api.listAdminOrderEvents(request(actors[0],
    { orderId: first.id, limit: 2 }), services);
  assert.deepEqual(finalTimeline.result.events.map((entry) => entry.type),
    ['DELIVERED', 'OUT_FOR_DELIVERY']);
  assert.ok(finalTimeline.result.nextCursor);
  await assert.rejects(run(actors[0], { orderId: first.id,
    action: 'MARK_SHIPPED', expectedRevision: 5,
    operationId: op('after-delivery') }), { code: 'failed-precondition' });
  const v2line = { ...line, pricingVersion: 2, baseSellingLineTotalMinor: 189900,
    catalogMrpSavingsMinor: 160000, promotionDiscountMinor: 18990,
    couponDiscountMinor: 0, lineTotalMinor: 170910 };
  const v2 = await order('v2', { schemaVersion: 2, pricingVersion: 2,
    baseSellingSubtotalMinor: 189900, catalogMrpSavingsMinor: 160000,
    promotionDiscountMinor: 18990, couponDiscountMinor: 0,
    effectiveSubtotalMinor: 170910, totalMinor: 170910 }, v2line);
  await run(actors[0], input(v2, op('v2')));
  assert.equal((await v2.get()).get('totalMinor'), 170910);
  assert.deepEqual((await v2.collection('items').doc('1').get()).data(), v2line);
  const invalid = await order('invalid', { itemCount: 2 });
  await assert.rejects(run(actors[0], input(invalid, op('invalid'))),
    { code: 'failed-precondition' });
  assert.equal((await invalid.get()).get('revision'), undefined);
  assert.equal((await db.doc(`adminAuditLogs/${op('invalid')}`).get()).exists, false);
  for (const [suffix, changes, item] of [
    ['badrevision', { revision: -1 }, line],
    ['unknown', { status: 'UNKNOWN' }, line],
    ['oldmetadata', { lifecycleUpdatedAt: stamp }, line],
    ['baditem', {}, { ...line, quantity: 0 }],
    ['empty', {}, null],
  ]) {
    const ref = await order(suffix, changes, item);
    await assert.rejects(run(actors[0], input(ref, op(suffix))),
      { code: 'failed-precondition' });
    assert.equal((await ref.get()).get('status'), changes.status ?? 'CONFIRMED');
    assert.equal((await ref.collection('events').get()).size, 0);
  }
  const excess = await order('excess');
  for (let index = 2; index <= 51; index += 1) {
    await excess.collection('items').doc(String(index)).set(line);
  }
  await assert.rejects(run(actors[0], input(excess, op('excess'))),
    { code: 'failed-precondition' });
  const priorEvent = await order('priorevent');
  await priorEvent.collection('events').doc('evt_prior').set({ schemaVersion: 1 });
  await assert.rejects(run(actors[0], input(priorEvent, op('priorevent'))),
    { code: 'failed-precondition' });
  const collision = await order('collision');
  await db.doc(`adminAuditLogs/${op('crossfeature')}`).set({ kind: 'MARKETING_BANNER_MUTATION' });
  await assert.rejects(run(actors[0], input(collision, op('crossfeature'))),
    { code: 'failed-precondition' });
  await db.doc(`orderOperationResults/${op('orphan')}`).set({ schemaVersion: 1 });
  await assert.rejects(reconcile(actors[0], op('orphan')),
    { code: 'failed-precondition' });
  assert.deepEqual((await reconcile(actors[0], op('absent'))).result,
    { state: 'UNCONFIRMED', result: null });
  const stale = await order('stale');
  await assert.rejects(run(actors[0], { ...input(stale, op('stale')), expectedRevision: 1 }),
    { code: 'aborted' });
  const concurrent = await order('concurrent');
  const outcomes = await Promise.allSettled([
    run(actors[0], input(concurrent, op('race-a'))),
    run(actors[1], input(concurrent, op('race-b'))),
  ]);
  assert.equal(outcomes.filter((value) => value.status === 'fulfilled').length, 1);
  assert.equal((await concurrent.get()).get('revision'), 1);
  assert.equal((await concurrent.collection('events').get()).size, 1);
  const shipmentOutcomes = await Promise.allSettled([
    run(actors[0], { orderId: concurrent.id, action: 'MARK_SHIPPED',
      expectedRevision: 1, operationId: op('ship-race-a') }),
    run(actors[1], { orderId: concurrent.id, action: 'MARK_SHIPPED',
      expectedRevision: 1, operationId: op('ship-race-b') }),
  ]);
  assert.equal(shipmentOutcomes.filter((value) => value.status === 'fulfilled').length, 1);
  assert.equal((await concurrent.get()).get('revision'), 2);
  assert.equal((await concurrent.collection('events').get()).size, 2);
  const identical = await order('identical');
  const duplicate = await Promise.all([
    run(actors[0], input(identical, op('same'))),
    run(actors[0], input(identical, op('same'))),
  ]);
  assert.deepEqual(duplicate[0], duplicate[1]);
  assert.equal((await identical.collection('events').get()).size, 1);
  const injected = await order('injected');
  const injectSession = { uid: actors[1], grantVersion: 1 };
  const injectDb = { doc: (path) => db.doc(path),
    runTransaction: (callback) => db.runTransaction(async (tx) => {
      await callback(tx);
      throw new Error('controlled precommit failure');
    }) };
  await assert.rejects(recovery.transitionOrder(injectDb, injectSession,
    input(injected, op('injected'))), /controlled precommit failure/);
  assert.equal((await injected.get()).get('status'), 'CONFIRMED');
  assert.equal((await injected.collection('events').get()).size, 0);
  assert.equal((await db.doc(`adminAuditLogs/${op('injected')}`).get()).exists, false);
  assert.equal((await db.doc(`orderOperationResults/${op('injected')}`).get()).exists, false);
  const changed = await order('grantchange');
  const changedGrant = db.doc(`adminRoleGrants/${actors[1]}`);
  let changedOnce = false;
  const changeDb = { doc: (path) => db.doc(path),
    runTransaction: (callback) => db.runTransaction(async (tx) => {
      const value = await callback(tx);
      if (!changedOnce) {
        changedOnce = true;
        await changedGrant.update({ version: 2 });
      }
      return value;
    }) };
  await assert.rejects(recovery.transitionOrder(changeDb, injectSession,
    input(changed, op('grantchange'))), { code: 'permission-denied' });
  assert.equal((await changed.get()).get('status'), 'CONFIRMED');
  assert.equal((await db.doc(`adminAuditLogs/${op('grantchange')}`).get()).exists, false);
  const renewedGrant = db.doc(`adminRoleGrants/${actors[0]}`);
  await renewedGrant.update({ version: 2 });
  assert.deepEqual((await reconcile(actors[0], key)).result.result, packed.result);
  await assert.rejects(run(actors[0], input(first, key)),
    { code: 'failed-precondition' });
  await renewedGrant.update({ scopes: ['catalog'] });
  await assert.rejects(reconcile(actors[0], key), { code: 'permission-denied' });
  await renewedGrant.update({ scopes: ['orders'], active: false });
  await assert.rejects(reconcile(actors[0], key), { code: 'permission-denied' });
  console.log('C7.2.2 order mutation Firestore emulator: passed');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
