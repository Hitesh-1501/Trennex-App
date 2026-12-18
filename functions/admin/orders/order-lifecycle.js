'use strict';

const ACTION = 'MARK_PACKED';

function allowedActions(order, valid) {
  if (!valid || !order || order.status !== 'CONFIRMED'
      || !Number.isSafeInteger(order.revision) || order.revision < 0
      || order.cancelledAt || order.cancellationRequestId || order.lastEventId) return [];
  return [ACTION];
}

function transition(order, valid, action, expectedRevision) {
  if (action !== ACTION) return { allowed: false, reason: 'UNSUPPORTED_ACTION' };
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    return { allowed: false, reason: 'INVALID_REVISION' };
  }
  if (order?.revision !== expectedRevision) return { allowed: false, reason: 'STALE_REVISION' };
  if (!allowedActions(order, valid).includes(ACTION)) {
    return { allowed: false, reason: 'ORDER_NOT_ELIGIBLE' };
  }
  if (!Number.isSafeInteger(expectedRevision + 1)) {
    return { allowed: false, reason: 'REVISION_OVERFLOW' };
  }
  return { allowed: true, nextStatus: 'PACKED', nextRevision: expectedRevision + 1 };
}

module.exports = { ACTION, allowedActions, transition };
