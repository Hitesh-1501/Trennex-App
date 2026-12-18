'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const c = require('./order-cursor');
const secret = 'locally-injected-test-key-at-least-thirty-two-bytes';
const input = { status: 'CONFIRMED', placedFrom: null, placedBefore: null,
  limit: 25, cursor: null };
const session = { uid: 'admin_a', grantVersion: 2 };
const last = { seconds: 1797518400, nanoseconds: 0, id: 'order_a' };
const now = 1797518500000;

test('signed cursor validates identity, grant, filters, type and expiry', () => {
  const value = c.encode('orders', input, session, last, secret, now);
  const withCursor = { ...input, cursor: value };
  assert.deepEqual(c.decode('orders', withCursor, session, secret, now + 1), last);
  assert.throws(() => c.decode('orders', withCursor, session, secret, now + c.TTL_MS),
    { code: 'invalid-argument' });
  assert.throws(() => c.decode('orders', withCursor, { ...session, uid: 'other' }, secret, now + 1),
    { code: 'permission-denied' });
  assert.throws(() => c.decode('orders', withCursor,
    { ...session, grantVersion: 3 }, secret, now + 1), { code: 'permission-denied' });
  assert.throws(() => c.decode('orders', { ...withCursor, limit: 20 }, session, secret, now + 1),
    { code: 'invalid-argument' });
  assert.throws(() => c.decode('orders', { ...withCursor, status: 'PACKED' },
    session, secret, now + 1), { code: 'invalid-argument' });
  assert.throws(() => c.decode('events', withCursor, session, secret, now + 1),
    { code: 'invalid-argument' });
  assert.throws(() => c.decode('orders',
    { ...withCursor, cursor: `${value.slice(0, -1)}A` }, session, secret, now + 1),
  { code: 'invalid-argument' });
});

test('missing or short signing key fails closed', () => {
  assert.throws(() => c.key(undefined), { code: 'unavailable' });
  assert.throws(() => c.encode('orders', input, session, last, 'short', now),
    { code: 'unavailable' });
});
