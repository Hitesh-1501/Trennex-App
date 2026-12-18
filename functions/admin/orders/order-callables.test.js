'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const api = require('./order-callables');

function fixture(overrides = {}) {
  let reads = 0;
  const grant = { targetUid: 'admin_a', active: true,
    operationState: 'SUCCEEDED', version: 1, scopes: ['orders'] };
  const auth = { verifyIdToken: async (_token, revoked) => {
    assert.equal(revoked, true);
    if (overrides.authError) throw overrides.authError;
    return { uid: 'admin_a', trennexRole: 'admin' };
  }, getUser: async () => ({ disabled: overrides.disabled ?? false,
    customClaims: { trennexRole: 'admin' } }) };
  const db = { doc: () => ({ get: async () => {
    reads += 1;
    return { exists: true, data: () => ({ ...grant,
      ...(reads > 1 ? overrides.laterGrant : overrides.grant) }) };
  } }) };
  const request = { data: {}, auth: { uid: 'admin_a', token: { trennexRole: 'admin' } },
    rawRequest: { headers: { authorization: 'Bearer test-token' } },
    ...overrides.request };
  const calls = { list: 0, get: 0, events: 0 };
  const repository = { list: async () => { calls.list += 1; return { items: [], nextCursor: null }; },
    get: async () => { calls.get += 1; return { order: {}, items: [], allowedActions: [],
      readOnlyReason: 'ORDER_NOT_ELIGIBLE' }; },
    events: async () => { calls.events += 1; return { events: [], nextCursor: null }; } };
  return { request, services: { db, auth, repository,
    cursorSecret: 'local-only-secret-over-thirty-two-bytes' }, calls,
  reads: () => reads };
}

test('three read callables use scoped authentication twice and strict envelopes', async () => {
  const f = fixture();
  assert.deepEqual(await api.listAdminOrders(f.request, f.services),
    { schemaVersion: 1, result: { items: [], nextCursor: null } });
  assert.deepEqual(await api.getAdminOrder({ ...f.request, data: { orderId: 'order_a' } }, f.services),
    { schemaVersion: 1, result: { order: {}, items: [], allowedActions: [],
      readOnlyReason: 'ORDER_NOT_ELIGIBLE' } });
  assert.deepEqual(await api.listAdminOrderEvents({ ...f.request,
    data: { orderId: 'order_a' } }, f.services),
  { schemaVersion: 1, result: { events: [], nextCursor: null } });
  assert.equal(f.reads(), 6);
  assert.deepEqual(f.calls, { list: 1, get: 1, events: 1 });
});

test('signed-out, customer, wrong scope, inactive, revoked and changing grants deny data', async () => {
  for (const overrides of [
    { request: { auth: null } },
    { request: { auth: { uid: 'admin_a', token: {} } } },
    { grant: { scopes: ['catalog'] } },
    { grant: { active: false } },
    { grant: { version: 0 } },
    { disabled: true },
    { authError: { code: 'auth/id-token-revoked' } },
    { laterGrant: { version: 2 } },
    { laterGrant: { scopes: ['catalog'] } },
  ]) {
    const f = fixture(overrides);
    await assert.rejects(api.listAdminOrders(f.request, f.services),
      (error) => ['unauthenticated', 'permission-denied'].includes(error.code));
  }
});

test('invalid payloads and missing signing secret fail without protected data', async () => {
  const f = fixture();
  await assert.rejects(api.listAdminOrders({ ...f.request, data: { extra: 'x' } }, f.services),
    { code: 'invalid-argument' });
  assert.equal(f.calls.list, 0);
  await assert.rejects(api.listAdminOrders(f.request,
    { ...f.services, cursorSecret: undefined }), { code: 'unavailable' });
  assert.equal(f.calls.list, 0);
  assert.equal((await api.getAdminOrder({ ...f.request, data: { orderId: 'order_a' } },
    { ...f.services, cursorSecret: undefined })).schemaVersion, 1);
});
