'use strict';
const { randomBytes, createHash } = require('node:crypto');
const { Timestamp, FieldValue } = require('firebase-admin/firestore');
const { BannerError } = require('./banner-validation');
const c = require('./marketing-core');
const campaign = require('./campaign-repository');

const COLLECTION = 'coupons';
const normalize = (value) => value.replace(/-/g, '').toUpperCase();
const codeHash = (value) => createHash('sha256').update(normalize(value)).digest('hex');
const userHash = (uid) => createHash('sha256').update(uid).digest('hex');
function dto(id, data) {
  return { id, schemaVersion: 2, label: data.label, codeLast4: data.codeLast4,
    status: data.status, active: data.active, target: data.target, discount: data.discount,
    minEligibleMinor: data.minEligibleMinor, maxDiscountMinor: data.maxDiscountMinor,
    globalLimit: data.globalLimit, perUserLimit: data.perUserLimit,
    redeemedCount: data.redeemedCount, startAt: c.date(data.startAt),
    endAt: c.date(data.endAt), revision: data.revision,
    createdAt: c.date(data.createdAt), updatedAt: c.date(data.updatedAt) };
}
const list = (db, session, input) => c.page(db, COLLECTION, session, input, dto);
async function get(db, id) {
  const snap = await db.doc(`${COLLECTION}/${id}`).get();
  if (!snap.exists) throw new BannerError('not-found');
  return { coupon: dto(id, snap.data()) };
}
async function mutate(db, session, action, input) {
  const id = input.couponId ?? c.deterministicId('cpn', session, input.operationId);
  // Randomness is generated outside Firestore's transaction callback. A transaction retry
  // must retain the same code and reservation path.
  const code = action === 'CREATE' ? `TN${randomBytes(16).toString('hex').toUpperCase()}` : null;
  return db.runTransaction(async (tx) => {
    const opened = await c.open(tx, db, session, 'MARKETING_COUPON_MUTATION', action, input);
    if (opened.replay) return opened.replay;
    const ref = db.doc(`${COLLECTION}/${id}`);
    const snap = await tx.get(ref);
    const before = snap.exists ? snap.data() : null;
    if (action === 'CREATE' ? Boolean(before) : !before) throw new BannerError('failed-precondition');
    if ((before?.revision ?? 0) !== input.expectedRevision) throw new BannerError('aborted');
    if (before?.status === 'ARCHIVED') throw new BannerError('failed-precondition');
    const now = Timestamp.now();
    let reservation;
    if (action === 'CREATE') {
      reservation = db.doc(`couponCodes/${codeHash(code)}`);
      if ((await tx.get(reservation)).exists) throw new BannerError('already-exists');
    }
    let after;
    if (action === 'CREATE') {
      const { operationId, expectedRevision, ...fields } = input;
      after = { ...fields, schemaVersion: 2, status: 'DRAFT', active: false,
        codeHash: codeHash(code), codeLast4: code.slice(-4), redeemedCount: 0,
        startAt: fields.startAt ? Timestamp.fromDate(new Date(fields.startAt)) : null,
        endAt: fields.endAt ? Timestamp.fromDate(new Date(fields.endAt)) : null,
        revision: 1, createdAt: now, createdBy: session.uid, updatedAt: now,
        updatedBy: session.uid };
    } else if (action === 'UPDATE') {
      if (input.globalLimit !== undefined && input.globalLimit < before.redeemedCount) {
        throw new BannerError('failed-precondition');
      }
      const nextEnd = input.endAt === undefined ? before.endAt
        : input.endAt ? Timestamp.fromDate(new Date(input.endAt)) : null;
      if (before.startAt && nextEnd && before.startAt.toMillis() >= nextEnd.toMillis()) {
        throw new BannerError('failed-precondition');
      }
      if (input.active === true) await campaign.targets(tx, db, before.target);
      after = { ...before, ...input, endAt: nextEnd,
        active: input.active ?? before.active,
        status: input.active === undefined ? before.status : input.active ? 'ACTIVE' : 'INACTIVE',
        revision: before.revision + 1, updatedAt: now, updatedBy: session.uid };
      delete after.operationId; delete after.couponId; delete after.expectedRevision;
    } else {
      after = { ...before, active: false, status: 'ARCHIVED',
        revision: before.revision + 1, updatedAt: now, updatedBy: session.uid };
    }
    const response = { coupon: dto(id, after), ...(code ? { code } : {}) };
    tx.set(ref, after);
    if (reservation) tx.create(reservation, { couponId: id, createdAt: FieldValue.serverTimestamp() });
    // Keep the durable operation result code-free for audit and idempotency. Only this
    // private, expiring record can disclose the generated code on an exact-ID retry.
    c.record(tx, db, session, 'MARKETING_COUPON_MUTATION', action, input,
      opened.requestHash, 'coupon', id, before, after,
      { coupon: response.coupon }, { id, revision: after.revision });
    if (code) tx.create(db.doc(`marketingCouponRecoveryCodes/${input.operationId}`), {
      schemaVersion: 1, actorUid: session.uid, grantVersion: session.grantVersion,
      requestHash: opened.requestHash, couponId: id, code,
      couponCodeExpiresAt: Timestamp.fromMillis(now.toMillis() + 24 * 60 * 60 * 1000),
    });
    return response;
  });
}
function eligible(data, now) {
  return data.schemaVersion === 2 && data.status === 'ACTIVE' && data.active === true
    && c.inSchedule(data, now) && data.redeemedCount < data.globalLimit;
}
async function lookup(tx, db, code, uid, now = Date.now()) {
  const reservation = await tx.get(db.doc(`couponCodes/${codeHash(code)}`));
  if (!reservation.exists) return null;
  const id = reservation.data().couponId;
  if (typeof id !== 'string' || !c.ID.test(id)) return null;
  const ref = db.doc(`${COLLECTION}/${id}`);
  const snap = await tx.get(ref);
  if (!snap.exists || snap.data().codeHash !== codeHash(code) || !eligible(snap.data(), now)) return null;
  const userRef = db.doc(`couponUserCounts/${id}_${userHash(uid)}`);
  const user = await tx.get(userRef);
  if ((user.exists ? user.data().count : 0) >= snap.data().perUserLimit) return null;
  return { id, ref, userRef, data: snap.data(), userCount: user.exists ? user.data().count : 0 };
}
// Prepared for C6.6 checkout orchestration: call inside the existing order transaction
// after all eligibility/stock reads and only when the order itself will commit.
async function redeem(tx, db, selection, orderId, uid, amountMinor) {
  if (!selection || !c.ID.test(orderId) || !uid || !Number.isSafeInteger(amountMinor)
      || amountMinor < 0) throw new BannerError();
  const redemptionRef = db.doc(`couponRedemptions/${orderId}`);
  const existing = await tx.get(redemptionRef);
  if (existing.exists) {
    if (existing.data().couponId !== selection.id
        || existing.data().userHash !== userHash(uid)
        || existing.data().amountMinor !== amountMinor) throw new BannerError('already-exists');
    return false;
  }
  if (selection.data.redeemedCount >= selection.data.globalLimit
      || selection.userCount >= selection.data.perUserLimit) throw new BannerError('resource-exhausted');
  tx.update(selection.ref, { redeemedCount: selection.data.redeemedCount + 1 });
  tx.set(selection.userRef, { couponId: selection.id, userHash: userHash(uid),
    count: selection.userCount + 1, updatedAt: FieldValue.serverTimestamp() });
  tx.create(redemptionRef, {
    couponId: selection.id, orderId, userHash: userHash(uid), amountMinor,
    ruleRevision: selection.data.revision, createdAt: FieldValue.serverTimestamp(),
  });
  return true;
}
module.exports = { list, get, mutate, eligible, lookup, redeem, dto, codeHash, normalize };
