'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const validation = require('./order-validation');
const recovery = require('./order-recovery');
const lifecycle = require('./order-lifecycle');

const input = { orderId: 'ord_one', action: 'MARK_PACKED', expectedRevision: 0,
  operationId: 'operation-001' };
test('mutation and reconciliation accept only strict approved inputs', () => {
  assert.deepEqual(validation.mutation(input), input);
  assert.deepEqual(validation.reconciliation({ operationId: input.operationId }),
    { operationId: input.operationId });
  for (const change of [{ action: 'MARK_CANCELLED' }, { expectedRevision: -1 },
    { expectedRevision: 1.5 }, { expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
    { operationId: 'short' }, { orderId: 'bad/path' }, { actorUid: 'admin' }]) {
    assert.throws(() => validation.mutation({ ...input, ...change }), { code: 'invalid-argument' });
  }
  assert.throws(() => validation.reconciliation({ operationId: input.operationId, uid: 'x' }));
  assert.throws(() => validation.reconciliation({ operationId: 'short' }));
});
test('canonical request identity and event ID bind stable operation coordinates', () => {
  assert.equal(recovery.requestHash('admin', input), recovery.requestHash('admin', { ...input }));
  assert.notEqual(recovery.requestHash('admin', input),
    recovery.requestHash('other', input));
  assert.notEqual(recovery.requestHash('admin', input),
    recovery.requestHash('admin', { ...input, expectedRevision: 1 }));
  assert.notEqual(recovery.eventId(input),
    recovery.eventId({ ...input, orderId: 'ord_two' }));
  assert.match(recovery.eventId(input), /^evt_[a-f0-9]{32}$/);
});
test('revision overflow rejects before a write can be prepared', () => {
  const state = lifecycle.transition({ status: 'CONFIRMED', revision: Number.MAX_SAFE_INTEGER },
    true, 'MARK_PACKED', Number.MAX_SAFE_INTEGER);
  assert.equal(state.allowed, false);
  assert.equal(state.reason, 'REVISION_OVERFLOW');
});
test('audit and recovery pair must agree on actor, hash, result and prior revision', () => {
  const eventId = recovery.eventId(input);
  const safe = { orderId: input.orderId, revision: 1, status: 'PACKED', eventId };
  const stamp = Timestamp.now();
  const audit = { schemaVersion: 1, kind: 'ORDER_MUTATION', feature: 'ORDER',
    operationId: input.operationId, actorUid: 'admin', grantVersion: 1,
    action: 'MARK_PACKED', targetType: 'order', targetId: input.orderId,
    requestHash: recovery.requestHash('admin', input),
    before: { status: 'CONFIRMED', revision: 0 },
    after: { status: 'PACKED', revision: 1 }, eventId, result: safe, createdAt: stamp };
  const result = { schemaVersion: 1, orderId: input.orderId, actorUid: 'admin',
    grantVersion: 1, action: 'MARK_PACKED', requestHash: audit.requestHash,
    result: safe, createdAt: stamp };
  const snap = (data) => ({ exists: Boolean(data), data: () => data });
  assert.deepEqual(recovery.verifyPair(snap(audit), snap(result),
    { uid: 'admin', grantVersion: 1 }, input.operationId).result, safe);
  assert.equal(recovery.verifyPair(snap(null), snap(null),
    { uid: 'admin', grantVersion: 1 }, input.operationId), null);
  assert.throws(() => recovery.verifyPair(snap(audit), snap(null),
    { uid: 'admin', grantVersion: 1 }, input.operationId), { code: 'failed-precondition' });
  assert.throws(() => recovery.verifyPair(snap(audit), snap(result),
    { uid: 'other', grantVersion: 1 }, input.operationId), { code: 'permission-denied' });
  assert.throws(() => recovery.verifyPair(snap(audit), snap({ ...result, requestHash: 'bad' }),
    { uid: 'admin', grantVersion: 1 }, input.operationId), { code: 'failed-precondition' });
  assert.throws(() => recovery.verifyPair(snap(audit), snap(result),
    { uid: 'admin', grantVersion: 0 }, input.operationId), { code: 'failed-precondition' });
  const wrongStatus = { ...safe, status: 'SHIPPED' };
  assert.throws(() => recovery.verifyPair(snap({ ...audit, result: wrongStatus }),
    snap({ ...result, result: wrongStatus }),
    { uid: 'admin', grantVersion: 1 }, input.operationId), { code: 'failed-precondition' });
});
