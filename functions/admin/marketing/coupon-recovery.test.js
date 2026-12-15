'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const { couponRecoveryCode } = require('./marketing-core');

const session = { uid: 'admin-one', grantVersion: 4 };
const requestHash = 'reviewed-request-hash';
const code = `TN${'A'.repeat(32)}`;
const expiresAt = 1_800_000_000_000;
const snap = (changes = {}) => ({ exists: true, data: () => ({
  actorUid: session.uid, grantVersion: session.grantVersion, requestHash, code,
  couponCodeExpiresAt: Timestamp.fromMillis(expiresAt), ...changes,
}) });

test('coupon recovery is repeatable before the server deadline and closed at it', () => {
  assert.equal(couponRecoveryCode(snap(), session, requestHash, expiresAt - 86_400_000), code);
  assert.equal(couponRecoveryCode(snap(), session, requestHash, expiresAt - 1), code);
  assert.equal(couponRecoveryCode(snap(), session, requestHash, expiresAt - 1), code);
  assert.equal(couponRecoveryCode(snap(), session, requestHash, expiresAt), null);
  assert.equal(couponRecoveryCode(snap(), session, requestHash, expiresAt + 1), null);
  assert.equal(couponRecoveryCode({ exists: false }, session, requestHash, expiresAt - 1), null);
  assert.equal(couponRecoveryCode(snap({ couponCodeExpiresAt: null }), session,
    requestHash, expiresAt - 1), null);
});

test('coupon recovery rejects another actor, grant version or request', () => {
  assert.throws(() => couponRecoveryCode(snap(), { ...session, uid: 'other' },
    requestHash, expiresAt - 1), { code: 'permission-denied' });
  assert.throws(() => couponRecoveryCode(snap(), { ...session, grantVersion: 5 },
    requestHash, expiresAt - 1), { code: 'permission-denied' });
  assert.throws(() => couponRecoveryCode(snap(), session, 'other-hash',
    expiresAt - 1), { code: 'permission-denied' });
});
