'use strict';

// Single authoritative fulfillment progression. Resolution is a separate
// revisioned concern; cancellation is terminal and returns retain DELIVERED.
const STEPS = Object.freeze([
  ['CONFIRMED', 'MARK_PACKED', 'PACKED', 'ORDER_PACKED'],
  ['PACKED', 'MARK_SHIPPED', 'SHIPPED', 'ORDER_SHIPPED'],
  ['SHIPPED', 'MARK_IN_TRANSIT', 'IN_TRANSIT', 'ORDER_IN_TRANSIT'],
  ['IN_TRANSIT', 'MARK_OUT_FOR_DELIVERY', 'OUT_FOR_DELIVERY', 'ORDER_OUT_FOR_DELIVERY'],
  ['OUT_FOR_DELIVERY', 'MARK_DELIVERED', 'DELIVERED', 'ORDER_DELIVERED'],
]);
const ACTION = 'MARK_PACKED'; // Historical public constant.
const byAction = new Map(STEPS.map((step) => [step[1], step]));
const byStatus = new Map(STEPS.map((step) => [step[0], step]));

function allowedActions(order, valid) {
  if (!valid || !order || !Number.isSafeInteger(order.revision)
      || order.revision < 0 || order.cancelledAt || order.cancellationRequestId)
    return [];
  const step = byStatus.get(order.status);
  if (step && (order.status === 'CONFIRMED' ? !order.lastEventId : !!order.lastEventId))
    return ['CONFIRMED', 'PACKED'].includes(order.status)
      ? [step[1], 'CANCEL_ORDER'] : [step[1]];
  if (order.status === 'DELIVERED' && order.lastEventId) {
    if (order.returnState === 'REQUESTED') return ['APPROVE_RETURN', 'REJECT_RETURN'];
    if (order.returnState === 'APPROVED') return ['CONFIRM_RETURN'];
  }
  return [];
}

function transition(order, valid, action, expectedRevision) {
  const step = byAction.get(action);
  if (!step) return { allowed: false, reason: 'UNSUPPORTED_ACTION' };
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    return { allowed: false, reason: 'INVALID_REVISION' };
  }
  if (order?.revision !== expectedRevision) return { allowed: false, reason: 'STALE_REVISION' };
  if (!allowedActions(order, valid).includes(action)) {
    return { allowed: false, reason: 'ORDER_NOT_ELIGIBLE' };
  }
  if (!Number.isSafeInteger(expectedRevision + 1)) {
    return { allowed: false, reason: 'REVISION_OVERFLOW' };
  }
  return { allowed: true, beforeStatus: step[0], nextStatus: step[2],
    summaryCode: step[3], nextRevision: expectedRevision + 1 };
}

module.exports = { ACTION, STEPS, allowedActions, transition };
