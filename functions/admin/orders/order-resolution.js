'use strict';

const { createHash } = require('node:crypto');
const { FieldPath, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { validGrant } = require('../../admin-authorization');
const { quantities } = require('../inventory/inventory-model');
const { readCancellationRegistration, writeCancellationRegistration } =
  require('../dashboard/order-metrics/metric-registration');
const { OrderError, detailProjection, validateEventHistory } = require('./order-validation');
const { canonical, eventId } = require('./order-recovery');
const { readReturnSuspensions } = require('../reviews/review-return');

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const OPERATION = /^[A-Za-z0-9_-]{10,128}$/;
const REASONS = new Set(['CHANGED_MIND', 'ORDER_MISTAKE', 'OTHER',
  'DAMAGED', 'WRONG_ITEM', 'NOT_AS_DESCRIBED', 'UNFULFILLABLE', 'INELIGIBLE']);
const ADMIN = new Set(['CANCEL_ORDER', 'APPROVE_RETURN', 'REJECT_RETURN', 'CONFIRM_RETURN']);
const CUSTOMER = new Set(['CANCEL_ORDER', 'REQUEST_RETURN']);
const EVENT = Object.freeze({ CANCEL_ORDER: 'CANCELLED', REQUEST_RETURN: 'RETURN_REQUESTED',
  APPROVE_RETURN: 'RETURN_APPROVED', REJECT_RETURN: 'RETURN_REJECTED',
  CONFIRM_RETURN: 'RETURN_RECEIVED' });

function request(input, actorType) {
  const actions = actorType === 'ADMIN' ? ADMIN : CUSTOMER;
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || !actions.has(input.action) || !ID.test(input.orderId ?? '')
      || !OPERATION.test(input.operationId ?? '')
      || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)
    throw new OrderError();
  const needsReason = ['CANCEL_ORDER', 'REQUEST_RETURN', 'REJECT_RETURN'].includes(input.action);
  const needsDisposition = input.action === 'CONFIRM_RETURN';
  const keys = ['orderId', 'action', 'expectedRevision', 'operationId',
    ...(needsReason ? ['reasonCode'] : []), ...(needsDisposition ? ['disposition'] : [])];
  if (Object.keys(input).sort().join(',') !== keys.sort().join(',')
      || (needsReason && !REASONS.has(input.reasonCode))
      || (needsDisposition && !['RESTOCKABLE', 'NON_RESTOCKABLE'].includes(input.disposition)))
    throw new OrderError();
  return input;
}
function hash(uid, actorType, input) {
  return createHash('sha256').update(canonical({ actorUid: uid,
    actorType, feature: 'ORDER_RESOLUTION', ...input })).digest('hex');
}
function resultRef(db, actorType, operationId) {
  return db.doc(`${actorType === 'ADMIN' ? 'orderResolutionResults'
    : 'customerOrderOperationResults'}/${operationId}`);
}
function verifiedResult(value, orderId, operationId) {
  if (!value || value.orderId !== orderId
      || !Number.isSafeInteger(value.revision) || value.revision < 1
      || !['CONFIRMED', 'PACKED', 'DELIVERED', 'CANCELLED'].includes(value.status)
      || ![null, 'REQUESTED', 'APPROVED', 'REJECTED', 'RECEIVED'].includes(value.returnState)
      || value.eventId !== eventId({ orderId, operationId }))
    throw new OrderError('failed-precondition');
  return value;
}
async function authorize(tx, db, actor) {
  if (actor.type === 'ADMIN') {
    const grant = await tx.get(db.doc(`adminRoleGrants/${actor.uid}`));
    if (!grant.exists || !validGrant(grant.data(), actor.uid, 'orders')
        || grant.get('version') !== actor.grantVersion)
      throw new OrderError('permission-denied');
  }
}
function returnWindow(items) {
  // Free-text policies are not interpreted generically. Unknown/ambiguous text
  // cannot authorize a customer return.
  const days = items.map((item) => {
    const match = /^(\d{1,2})[- ]day returns?$/i.exec(item.get('returnPolicy') ?? '');
    return match ? Number(match[1]) : 0;
  });
  return days.length && days.every((day) => day >= 1 && day <= 30)
    ? Math.min(...days) : 0;
}
function restock(tx, db, items, inventorySnaps, catalogSnaps,
  orderId, operationId, reason, now) {
  const totals = new Map();
  for (const item of items) {
    const data = item.data();
    const key = `${data.productId}:${data.variantId}`;
    const prior = totals.get(key);
    const quantity = (prior?.quantity || 0) + data.quantity;
    if (!Number.isSafeInteger(quantity) || quantity < 1)
      throw new OrderError('failed-precondition');
    totals.set(key, { productId: data.productId, variantId: data.variantId, quantity });
  }
  for (const target of totals.values()) {
    const ref = db.doc(`inventory/${target.variantId}`);
    const snap = inventorySnaps.get(ref.path);
    if (!snap?.exists) throw new OrderError('failed-precondition');
    const product = catalogSnaps.get(`products/${target.productId}`);
    const variant = catalogSnaps.get(`products/${target.productId}/variants/${target.variantId}`);
    if (!product?.exists || !variant?.exists || product.get('status') !== 'ACTIVE'
        || variant.get('active') !== true || variant.get('productId') !== target.productId)
      throw new OrderError('failed-precondition');
    let before;
    try { before = quantities(snap.data(), target.variantId); }
    catch { throw new OrderError('failed-precondition'); }
    if (before.productId !== target.productId) throw new OrderError('failed-precondition');
    const onHand = before.onHand + target.quantity;
    const available = before.available + target.quantity;
    const revision = before.revision + 1;
    if (![onHand, available, revision].every(Number.isSafeInteger))
      throw new OrderError('failed-precondition');
    const movementId = `rst_${createHash('sha256').update(
      `${orderId}:${operationId}:${target.variantId}`).digest('hex').slice(0, 32)}`;
    tx.update(ref, { onHand, available, revision, updatedAt: now });
    tx.create(db.doc(`stockMovements/${movementId}`), {
      schemaVersion: 1, productId: target.productId, variantId: target.variantId,
      kind: 'RECEIPT', deltaOnHand: target.quantity,
      beforeOnHand: before.onHand, afterOnHand: onHand,
      beforeAvailable: before.available, afterAvailable: available,
      beforeRevision: before.revision, afterRevision: revision,
      reasonCode: reason, note: '', actorUid: null,
      checkoutOrderId: orderId, createdAt: now,
    });
  }
}
function eligibility(order, items, input, at) {
  const state = order.data();
  if (input.action === 'CANCEL_ORDER') return ['CONFIRMED', 'PACKED'].includes(state.status)
    && !state.returnState && !state.cancelledAt;
  if (input.action === 'REQUEST_RETURN') {
    const days = returnWindow(items);
    return state.status === 'DELIVERED' && !state.returnState && days > 0
      && state.deliveredAt instanceof Timestamp
      && at.toMillis() >= state.deliveredAt.toMillis()
      && at.toMillis() - state.deliveredAt.toMillis() <= days * 86_400_000;
  }
  if (input.action === 'APPROVE_RETURN' || input.action === 'REJECT_RETURN')
    return state.status === 'DELIVERED' && state.returnState === 'REQUESTED';
  if (input.action === 'CONFIRM_RETURN')
    return state.status === 'DELIVERED' && state.returnState === 'APPROVED';
  return false;
}
async function mutate(db, actor, input) {
  request(input, actor.type);
  const digest = hash(actor.uid, actor.type, input);
  const operationRef = resultRef(db, actor.type, input.operationId);
  const auditRef = db.doc(`adminAuditLogs/${input.operationId}`);
  return db.runTransaction(async (tx) => {
    await authorize(tx, db, actor);
    const [prior, audit] = await Promise.all([tx.get(operationRef), tx.get(auditRef)]);
    if (prior.exists) {
      const value = prior.data();
      if (value.actorUid !== actor.uid || value.actorType !== actor.type)
        throw new OrderError('permission-denied');
      if (value.requestHash !== digest || value.orderId !== input.orderId)
        throw new OrderError('already-exists');
      if (actor.type === 'ADMIN' && value.grantVersion !== actor.grantVersion)
        throw new OrderError('failed-precondition');
      if (actor.type === 'ADMIN' && (!audit.exists
          || audit.get('requestHash') !== value.requestHash
          || audit.get('actorUid') !== actor.uid
          || canonical(audit.get('result')) !== canonical(value.result)))
        throw new OrderError('failed-precondition');
      if (actor.type === 'CUSTOMER') {
        const own = await tx.get(db.doc(`orders/${input.orderId}`));
        if (!own.exists || own.get('userId') !== actor.uid)
          throw new OrderError('permission-denied');
      }
      return verifiedResult(value.result, input.orderId, input.operationId);
    }
    if (audit.exists) throw new OrderError('already-exists');
    const orderRef = db.doc(`orders/${input.orderId}`);
    const order = await tx.get(orderRef);
    if (!order.exists) throw new OrderError('not-found');
    if (actor.type === 'CUSTOMER' && order.get('userId') !== actor.uid)
      throw new OrderError('permission-denied');
    const itemsSnap = await tx.get(orderRef.collection('items')
      .orderBy(FieldPath.documentId()).limit(51));
    const eventsSnap = await tx.get(orderRef.collection('events')
      .orderBy(FieldPath.documentId()).limit(9));
    if (itemsSnap.size > 50) throw new OrderError('failed-precondition');
    const detail = detailProjection(order, itemsSnap.docs);
    if (!detail.validForMutation)
      throw new OrderError('failed-precondition');
    if (detail.order.totalMinor === null || detail.order.revision !== input.expectedRevision
        || input.expectedRevision >= 8) throw new OrderError('aborted');
    validateEventHistory({ status: detail.order.status, returnState: order.get('returnState'),
      revision: detail.order.revision, lastEventId: order.get('lastEventId') },
    eventsSnap.docs, input.orderId);
    const at = Timestamp.now();
    if (!eligibility(order, itemsSnap.docs, input, at))
      throw new OrderError('failed-precondition');
    const restore = input.action === 'CANCEL_ORDER'
      || (input.action === 'CONFIRM_RETURN' && input.disposition === 'RESTOCKABLE');
    const targets = new Map();
    if (restore) for (const item of itemsSnap.docs) {
      const key = `inventory/${item.get('variantId')}`;
      if (!targets.has(key)) targets.set(key, db.doc(key));
    }
    const inventory = new Map();
    for (const ref of targets.values()) inventory.set(ref.path, await tx.get(ref));
    const catalog = new Map();
    if (restore) for (const item of itemsSnap.docs) {
      const productId = item.get('productId');
      const variantId = item.get('variantId');
      for (const ref of [db.doc(`products/${productId}`),
        db.doc(`products/${productId}/variants/${variantId}`)]) {
        if (!catalog.has(ref.path)) catalog.set(ref.path, await tx.get(ref));
      }
    }
    const id = eventId(input);
    const eventRef = orderRef.collection('events').doc(id);
    if ((await tx.get(eventRef)).exists) throw new OrderError('failed-precondition');
    const metric = input.action === 'CANCEL_ORDER'
      ? await readCancellationRegistration(tx, db, input.orderId) : null;
    let suspendReviews = null;
    if (input.action === 'REQUEST_RETURN') {
      try { suspendReviews = await readReturnSuspensions(tx, db, order, itemsSnap.docs, at); }
      catch (error) {
        if (error instanceof TypeError) throw new OrderError('failed-precondition');
        throw error;
      }
    }
    const type = EVENT[input.action];
    const revision = input.expectedRevision + 1;
    const result = { orderId: input.orderId, revision,
      status: input.action === 'CANCEL_ORDER' ? 'CANCELLED' : detail.order.status,
      returnState: input.action === 'REQUEST_RETURN' ? 'REQUESTED'
        : input.action === 'APPROVE_RETURN' ? 'APPROVED'
          : input.action === 'REJECT_RETURN' ? 'REJECTED'
            : input.action === 'CONFIRM_RETURN' ? 'RECEIVED'
              : order.get('returnState') ?? null,
      eventId: id };
    const now = FieldValue.serverTimestamp();
    const changes = { revision, lastEventId: id, lifecycleUpdatedAt: now, updatedAt: now };
    if (input.action === 'CANCEL_ORDER') {
      Object.assign(changes, { status: 'CANCELLED', cancelledAt: at,
        cancellationReasonCode: input.reasonCode,
        simulatedRefund: { schemaVersion: 1, simulated: true,
          id: `sim_${createHash('sha256').update(input.orderId).digest('hex').slice(0, 32)}`,
          orderId: input.orderId, eventId: id,
          status: 'NOT_APPLICABLE_UNPAID_COD', eligibleMinor: 0,
          processedMinor: 0, currency: 'INR', createdAt: at } });
    } else if (input.action === 'REQUEST_RETURN') Object.assign(changes, {
      returnState: 'REQUESTED', returnReasonCode: input.reasonCode, returnRequestedAt: at });
    else if (input.action === 'APPROVE_RETURN') Object.assign(changes, {
      returnState: 'APPROVED', returnDecidedAt: at });
    else if (input.action === 'REJECT_RETURN') Object.assign(changes, {
      returnState: 'REJECTED', returnDecidedAt: at,
      returnDecisionReasonCode: input.reasonCode });
    else if (input.action === 'CONFIRM_RETURN') Object.assign(changes, {
      returnState: 'RECEIVED', returnReceivedAt: at,
      returnRestocked: input.disposition === 'RESTOCKABLE',
      simulatedRefund: { schemaVersion: 1, simulated: true,
        id: `sim_${createHash('sha256').update(input.orderId).digest('hex').slice(0, 32)}`,
        orderId: input.orderId, eventId: id,
        status: 'UNAVAILABLE_COLLECTION_UNVERIFIED',
        eligibleMinor: detail.order.totalMinor, processedMinor: 0,
        currency: 'INR', createdAt: at } });
    tx.update(orderRef, changes);
    if (suspendReviews) suspendReviews();
    tx.create(eventRef, { schemaVersion: 1, orderId: input.orderId,
      sequence: revision, type, summaryCode: `ORDER_${type}`, occurredAt: at });
    if (metric) writeCancellationRegistration(tx, metric, {
      orderId: input.orderId, placedAt: order.get('placedAt'),
      cancelledAt: at, totalMinor: detail.order.totalMinor, currency: 'INR' });
    if (restore) restock(tx, db, itemsSnap.docs, inventory, catalog, input.orderId,
      input.operationId, input.action === 'CANCEL_ORDER' ? 'ORDER_CANCELLED'
        : 'RETURN_RECEIVED', now);
    const record = { schemaVersion: 1, actorUid: actor.uid, actorType: actor.type,
      grantVersion: actor.type === 'ADMIN' ? actor.grantVersion : null,
      orderId: input.orderId, action: input.action, requestHash: digest,
      result, createdAt: at };
    tx.create(operationRef, record);
    if (actor.type === 'ADMIN') tx.create(auditRef, {
      schemaVersion: 1, kind: 'ORDER_RESOLUTION', feature: 'ORDER',
      operationId: input.operationId, actorUid: actor.uid,
      grantVersion: actor.grantVersion, action: input.action,
      targetType: 'order', targetId: input.orderId, requestHash: digest,
      before: { status: detail.order.status, revision: detail.order.revision },
      after: { status: result.status, revision }, eventId: id,
      result, createdAt: at });
    return result;
  });
}
async function reconcile(db, actor, operationId) {
  if (!OPERATION.test(operationId ?? '')) throw new OrderError();
  return db.runTransaction(async (tx) => {
    await authorize(tx, db, actor);
    const snap = await tx.get(resultRef(db, actor.type, operationId));
    if (!snap.exists) return { state: 'UNCONFIRMED', result: null };
    if (snap.get('actorUid') !== actor.uid || snap.get('actorType') !== actor.type)
      throw new OrderError('permission-denied');
    if (actor.type === 'ADMIN' && snap.get('grantVersion') !== actor.grantVersion)
      throw new OrderError('failed-precondition');
    if (actor.type === 'CUSTOMER') {
      const order = await tx.get(db.doc(`orders/${snap.get('orderId')}`));
      if (!order.exists || order.get('userId') !== actor.uid)
        throw new OrderError('permission-denied');
    }
    if (actor.type === 'ADMIN') {
      const audit = await tx.get(db.doc(`adminAuditLogs/${operationId}`));
      if (!audit.exists || audit.get('requestHash') !== snap.get('requestHash')
          || canonical(audit.get('result')) !== canonical(snap.get('result')))
        throw new OrderError('failed-precondition');
    }
    return { state: 'COMMITTED',
      result: verifiedResult(snap.get('result'), snap.get('orderId'), operationId) };
  });
}
module.exports = { request, hash, returnWindow, eligibility, mutate, reconcile };
