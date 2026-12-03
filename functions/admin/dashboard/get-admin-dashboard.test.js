const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getAdminDashboard } = require('./get-admin-dashboard');

const scopeSections = { catalog: 'catalog', inventory: 'inventory',
  orders: 'orders', promotions: 'promotions' };

function fixture(scopes = ['catalog'], overrides = {}) {
  const calls = { verify: 0, user: 0, grant: 0, load: 0 };
  const grant = { targetUid: 'admin-1', active: true, operationState: 'SUCCEEDED',
    version: 2, scopes };
  const auth = {
    verifyIdToken: async (_token, checkRevoked) => {
      assert.equal(checkRevoked, true);
      calls.verify += 1;
      if (overrides.verifyError) throw overrides.verifyError;
      return { uid: 'admin-1', trennexRole: 'admin', ...overrides.decoded };
    },
    getUser: async () => {
      calls.user += 1;
      return { disabled: false, customClaims: { trennexRole: 'admin' }, ...overrides.user };
    },
  };
  const db = { doc: (path) => {
    assert.equal(path, 'adminRoleGrants/admin-1');
    return { get: async () => {
      calls.grant += 1;
      return { exists: true, data: () => ({ ...grant,
        ...overrides.grant, ...(calls.grant > 1 ? overrides.secondGrant : {}) }) };
    } };
  } };
  const load = async (_db, actualScopes, options) => {
    calls.load += 1;
    if (overrides.loadError) throw overrides.loadError;
    assert.deepEqual(actualScopes, scopes);
    assert.deepEqual(options, { days: 7, lowStockThreshold: 5 });
    return { sections: Object.fromEntries(actualScopes.filter((scope) =>
      scopeSections[scope]).map((scope) => [scope, { count: 1 }])),
    window: { start: new Date('2026-11-26T00:00:00Z'),
      end: new Date('2026-12-03T00:00:00Z') } };
  };
  const request = { data: {}, auth: { uid: 'admin-1', token: { trennexRole: 'admin' } },
    rawRequest: { headers: { authorization: 'Bearer synthetic.token' } },
    ...overrides.request };
  return { request, services: { auth, db, load, now: () => Date.parse('2026-12-02T12:00:00Z') },
    calls };
}

test('returns only sections for current exact scopes and revalidates before return', async () => {
  for (const scopes of [['catalog'], ['inventory'], ['orders'], ['promotions'],
    ['catalog', 'inventory', 'orders', 'reviews', 'promotions', 'media', 'audit']]) {
    const f = fixture(scopes);
    const result = await getAdminDashboard(f.request, f.services);
    assert.deepEqual(Object.keys(result.sections), scopes.filter((scope) => scopeSections[scope]));
    assert.equal(result.schemaVersion, 1);
    assert.equal(result.timezone, 'UTC');
    assert.equal(result.currency, 'INR');
    assert.equal(f.calls.verify, 2);
    assert.equal(f.calls.user, 2);
    assert.equal(f.calls.grant, 2);
  }
});

test('rejects malformed and excessive parameters before authorization or reads', async () => {
  for (const data of [null, [], { uid: 'other' }, { days: 31 },
    { lowStockThreshold: 100 }, { payload: 'x'.repeat(20000) }]) {
    const f = fixture(['catalog'], { request: { data } });
    await assert.rejects(getAdminDashboard(f.request, f.services),
      { code: 'invalid-argument' });
    assert.equal(f.calls.verify, 0);
    assert.equal(f.calls.load, 0);
  }
});

test('rejects unauthenticated, non-admin, disabled and invalid grant callers', async () => {
  for (const change of [
    { request: { auth: null } },
    { request: { auth: { uid: 'admin-1', token: {} } } },
    { user: { disabled: true } },
    { grant: { active: false } },
    { grant: { operationState: 'PENDING' } },
    { grant: { version: 0 } },
  ]) {
    const f = fixture(['catalog'], change);
    await assert.rejects(getAdminDashboard(f.request, f.services), (error) =>
      ['unauthenticated', 'permission-denied'].includes(error.code));
    assert.equal(f.calls.load, 0);
  }
});

test('revocation or changed scopes during asynchronous retrieval denies the response', async () => {
  for (const secondGrant of [{ active: false }, { version: 3 },
    { scopes: ['orders'] }]) {
    const f = fixture(['catalog'], { secondGrant });
    await assert.rejects(getAdminDashboard(f.request, f.services),
      { code: 'permission-denied' });
    assert.equal(f.calls.load, 1);
    assert.equal(f.calls.grant, 2);
  }
});

test('infrastructure failures return sanitized unavailable errors', async () => {
  for (const change of [{ loadError: new Error('private order detail') },
    { verifyError: new Error('private auth detail') }]) {
    const f = fixture(['orders'], change);
    await assert.rejects(getAdminDashboard(f.request, f.services), (error) =>
      error.code === 'unavailable' && !error.message.includes('private'));
  }
});
