'use strict';

const { createHash } = require('node:crypto');
const { FieldPath, FieldValue } = require('firebase-admin/firestore');
const { validGrant } = require('../../admin-authorization');
const { OrderError, detailProjection, event } = require('./order-validation');
const { transition, STEPS } = require('./order-lifecycle');
const byAction = new Map(STEPS.map((step) => [step[1], step]));

const KIND = 'ORDER_MUTATION';
const FEATURE = 'ORDER';
const canonical = (value) => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
    : JSON.stringify(value);
function requestHash(uid, input) {
  return createHash('sha256').update(canonical({ actorUid: uid, feature: FEATURE,
    orderId: input.orderId, action: input.action, expectedRevision: input.expectedRevision,
    operationId: input.operationId })).digest('hex');
}
function eventId(input) {
  return `evt_${createHash('sha256').update(canonical({ orderId: input.orderId,
    operationId: input.operationId })).digest('hex').slice(0, 32)}`;
}
function refs(db, operationId) {
  return { audit: db.doc(`adminAuditLogs/${operationId}`),
    result: db.doc(`orderOperationResults/${operationId}`) };
}
function safeResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).sort().join(',') !== 'eventId,orderId,revision,status'
      || typeof value.orderId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.orderId)
      || !STEPS.some((step) => step[2] === value.status)
      || !Number.isSafeInteger(value.revision)
      || value.revision < 1 || typeof value.eventId !== 'string'
      || !/^evt_[a-f0-9]{32}$/.test(value.eventId)) throw new OrderError('failed-precondition');
  return { orderId: value.orderId, revision: value.revision,
    status: value.status, eventId: value.eventId };
}
function verifyPair(audit, recovery, session, operationId) {
  if (!audit.exists && !recovery.exists) return null;
  if (!audit.exists || !recovery.exists) throw new OrderError('failed-precondition');
  const a = audit.data(); const r = recovery.data();
  if (a.actorUid !== session.uid || r.actorUid !== session.uid) {
    throw new OrderError('permission-denied');
  }
  const step = byAction.get(a.action);
  if (!step || a.kind !== KIND || a.feature !== FEATURE
      || a.operationId !== operationId || a.targetType !== 'order'
      || r.schemaVersion !== 1 || a.schemaVersion !== 1
      || r.action !== a.action || r.orderId !== a.targetId
      || a.grantVersion !== r.grantVersion || !Number.isSafeInteger(a.grantVersion)
      || a.grantVersion < 1 || a.grantVersion > session.grantVersion
      || typeof a.requestHash !== 'string' || a.requestHash !== r.requestHash
      || !a.createdAt?.toMillis || !r.createdAt?.toMillis
      || a.before?.status !== step[0] || !Number.isSafeInteger(a.before?.revision)
      || a.before.revision < 0 || a.after?.status !== step[2]
      || a.after.revision !== a.before.revision + 1) {
    throw new OrderError('failed-precondition');
  }
  const result = safeResult(r.result);
  if (result.orderId !== a.targetId || result.status !== a.after.status
      || result.revision !== a.after.revision
      || result.eventId !== a.eventId || canonical(result) !== canonical(a.result)
      || result.eventId !== eventId({ orderId: result.orderId, operationId })
      || a.requestHash !== requestHash(session.uid, { orderId: result.orderId,
        action: a.action, expectedRevision: a.before.revision, operationId })) {
    throw new OrderError('failed-precondition');
  }
  return { result, hash: a.requestHash, grantVersion: a.grantVersion };
}
async function grant(tx, db, session) {
  const snap = await tx.get(db.doc(`adminRoleGrants/${session.uid}`));
  if (!snap.exists || !validGrant(snap.data(), session.uid, 'orders')
      || snap.get('version') !== session.grantVersion) throw new OrderError('permission-denied');
}
async function transitionOrder(db, session, input) {
  const { audit, result } = refs(db, input.operationId);
  const hash = requestHash(session.uid, input);
  return db.runTransaction(async (tx) => {
    await grant(tx, db, session);
    const auditSnap = await tx.get(audit);
    const resultSnap = await tx.get(result);
    const prior = verifyPair(auditSnap, resultSnap, session, input.operationId);
    if (prior) {
      if (prior.hash !== hash || prior.result.orderId !== input.orderId) {
        throw new OrderError('already-exists');
      }
      if (prior.grantVersion !== session.grantVersion) {
        throw new OrderError('failed-precondition');
      }
      return prior.result;
    }
    const orderRef = db.doc(`orders/${input.orderId}`);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new OrderError('not-found');
    const itemsSnap = await tx.get(orderRef.collection('items')
      .orderBy(FieldPath.documentId()).limit(51));
    if (itemsSnap.size > 50) throw new OrderError('failed-precondition');
    const eventsSnap = await tx.get(orderRef.collection('events')
      .orderBy(FieldPath.documentId()).limit(6));
    const detail = detailProjection(orderSnap, itemsSnap.docs);
    const state = transition({ status: detail.order.status, revision: detail.order.revision,
      cancelledAt: orderSnap.get('cancelledAt'),
      cancellationRequestId: orderSnap.get('cancellationRequestId'),
      lastEventId: orderSnap.get('lastEventId') },
    detail.allowedActions.includes(input.action), input.action, input.expectedRevision);
    if (!state.allowed) throw new OrderError(state.reason === 'STALE_REVISION'
      ? 'aborted' : 'failed-precondition');
    if (eventsSnap.size !== detail.order.revision) throw new OrderError('failed-precondition');
    const recorded = eventsSnap.docs.map((doc) => ({ id: doc.id, value: event(doc, input.orderId) }));
    if (new Set(recorded.map((entry) => entry.value.sequence)).size !== recorded.length
        || recorded.some((entry) => entry.value.sequence > detail.order.revision
          || STEPS[entry.value.sequence - 1]?.[2] !== entry.value.type))
      throw new OrderError('failed-precondition');
    if (state.beforeStatus === 'CONFIRMED') {
      if (!eventsSnap.empty) throw new OrderError('failed-precondition');
    } else {
      const latest = recorded.find((entry) => entry.value.sequence === detail.order.revision);
      if (!latest || latest.id !== orderSnap.get('lastEventId')
          || latest.value.type !== state.beforeStatus)
        throw new OrderError('failed-precondition');
    }
    const id = eventId(input);
    const eventRef = orderRef.collection('events').doc(id);
    if ((await tx.get(eventRef)).exists) throw new OrderError('failed-precondition');
    const committed = { orderId: input.orderId, revision: state.nextRevision,
      status: state.nextStatus, eventId: id };
    const now = FieldValue.serverTimestamp();
    const shipment = input.action === 'MARK_SHIPPED'
      ? { schemaVersion: 1, simulated: true,
        reference: `SIM-${createHash('sha256').update(input.orderId).digest('hex').slice(0,16).toUpperCase()}`,
        status: 'SHIPPED', dispatchedAt: now, deliveredAt: null }
      : input.action === 'MARK_PACKED' ? null
        : { ...orderSnap.get('shipment'), status: state.nextStatus,
          ...(input.action === 'MARK_DELIVERED' ? { deliveredAt: now } : {}) };
    tx.update(orderRef, { status: state.nextStatus, revision: state.nextRevision,
      lastEventId: id, lifecycleUpdatedAt: now, updatedAt: now,
      ...(shipment ? { shipment } : {}),
      ...(input.action === 'MARK_SHIPPED' ? { shippedAt: now } : {}),
      ...(input.action === 'MARK_DELIVERED' ? { deliveredAt: now } : {}) });
    tx.create(eventRef, { schemaVersion: 1, orderId: input.orderId,
      sequence: state.nextRevision, type: state.nextStatus,
      summaryCode: state.summaryCode,
      occurredAt: now });
    tx.create(audit, { schemaVersion: 1, kind: KIND, feature: FEATURE,
      operationId: input.operationId, actorUid: session.uid,
      grantVersion: session.grantVersion, action: input.action, targetType: 'order',
      targetId: input.orderId, requestHash: hash,
      before: { status: state.beforeStatus, revision: detail.order.revision },
      after: { status: state.nextStatus, revision: state.nextRevision },
      eventId: id, result: committed, createdAt: now });
    tx.create(result, { schemaVersion: 1, orderId: input.orderId, actorUid: session.uid,
      grantVersion: session.grantVersion, action: input.action,
      requestHash: hash, result: committed, createdAt: now });
    return committed;
  });
}
async function reconcile(db, session, operationId) {
  const { audit, result } = refs(db, operationId);
  return db.runTransaction(async (tx) => {
    await grant(tx, db, session);
    const a = await tx.get(audit);
    const r = await tx.get(result);
    const pair = verifyPair(a, r, session, operationId);
    return pair ? { state: 'COMMITTED', result: pair.result }
      : { state: 'UNCONFIRMED', result: null };
  }, { maxAttempts: 3 });
}
module.exports = { canonical, requestHash, eventId, safeResult, verifyPair,
  transitionOrder, reconcile };
