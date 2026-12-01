const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getAdminSession } = require('./get-admin-session');

function fixture(overrides = {}) {
  const calls = { verify: [], getUser: [], read: [], write: [] };
  const request = {
    data: {},
    auth: { uid: 'admin-1', token: { trennexRole: 'admin' } },
    rawRequest: { headers: { authorization: 'Bearer synthetic.token' } },
    ...overrides.request,
  };
  const grant = { targetUid: 'admin-1', active: true, operationState: 'SUCCEEDED',
    version: 3, scopes: ['catalog', 'orders'] , ...overrides.grant };
  const auth = {
    verifyIdToken: async (token, checkRevoked) => {
      calls.verify.push({ token, checkRevoked });
      if (overrides.verifyError) throw overrides.verifyError;
      return { uid: 'admin-1', trennexRole: 'admin', ...overrides.decoded };
    },
    getUser: async (uid) => {
      calls.getUser.push(uid);
      if (overrides.userError) throw overrides.userError;
      return { disabled: false, customClaims: { trennexRole: 'admin' }, ...overrides.user };
    },
  };
  const db = { doc: (name) => {
    calls.read.push(name);
    return { get: async () => {
      if (overrides.dbError) throw overrides.dbError;
      return { exists: overrides.exists ?? true, data: () => grant };
    } };
  } };
  return { request, services: { auth, db, now: () => 1700000000000 }, calls };
}

async function rejectsCode(f, code) {
  await assert.rejects(getAdminSession(f.request, f.services), (error) => error.code === code);
}

test('returns only a versioned, scoped, read-only trusted session', async () => {
  const f = fixture();
  assert.deepEqual(await getAdminSession(f.request, f.services), {
    schemaVersion: 1, uid: 'admin-1', role: 'admin',
    scopes: ['catalog', 'orders'], grantVersion: 3, verifiedAt: 1700000000000,
  });
  assert.deepEqual(f.calls.verify, [{ token: 'synthetic.token', checkRevoked: true }]);
  assert.deepEqual(f.calls.getUser, ['admin-1']);
  assert.deepEqual(f.calls.read, ['adminRoleGrants/admin-1']);
  assert.deepEqual(f.calls.write, []);
});

test('rejects signed-out, customer, claim-only, grant-only and legacy admin identities', async () => {
  for (const changes of [
    { request: { auth: null } },
    { request: { auth: { uid: 'admin-1', token: {} } } },
    { request: { auth: { uid: 'admin-1', token: { admin: true } } } },
    { exists: false },
    { decoded: { trennexRole: 'customer' } },
    { user: { customClaims: {} } },
  ]) {
    const f = fixture(changes);
    await rejectsCode(f, changes.request?.auth === null ? 'unauthenticated' : 'permission-denied');
  }
});

test('rejects inactive, incomplete, malformed or mismatched grants', async () => {
  for (const grant of [
    { active: false }, { operationState: 'PENDING' }, { operationState: 'INCOMPLETE' },
    { targetUid: 'other' }, { version: 0 }, { version: 1.5 },
    { scopes: [] }, { scopes: ['catalog', 'catalog'] }, { scopes: ['catalog', 'unknown'] },
    { scopes: 'catalog' },
  ]) await rejectsCode(fixture({ grant }), 'permission-denied');
});

test('rejects disabled, deleted and revoked identities', async () => {
  await rejectsCode(fixture({ user: { disabled: true } }), 'unauthenticated');
  await rejectsCode(fixture({ userError: { code: 'auth/user-not-found' } }), 'unauthenticated');
  await rejectsCode(fixture({ verifyError: { code: 'auth/id-token-revoked' } }), 'unauthenticated');
  await rejectsCode(fixture({ decoded: { uid: 'other' } }), 'permission-denied');
});

test('rejects caller-supplied identity, scope and unknown request data', async () => {
  for (const data of [{ uid: 'admin-1' }, { scopes: ['catalog'] }, { role: 'admin' },
    { payload: 'x'.repeat(10000) }, [], null]) {
    const f = fixture({ request: { data } });
    await rejectsCode(f, 'invalid-argument');
    assert.equal(f.calls.verify.length, 0);
  }
});

test('sanitizes infrastructure failures and never writes business data', async () => {
  for (const changes of [{ dbError: new Error('sensitive database detail') },
    { userError: new Error('sensitive auth detail') },
    { verifyError: new Error('sensitive token detail') }]) {
    const f = fixture(changes);
    await assert.rejects(getAdminSession(f.request, f.services), (error) =>
      error.code === 'unavailable' && !error.message.includes('sensitive'));
    assert.deepEqual(f.calls.write, []);
  }
});
