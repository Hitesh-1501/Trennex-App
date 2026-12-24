'use strict';

const { Timestamp } = require('firebase-admin/firestore');
const { allowedActions, STEPS } = require('./order-lifecycle');

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const STATUSES = new Set(['CONFIRMED', 'PACKED', 'SHIPPED', 'IN_TRANSIT',
  'OUT_FOR_DELIVERY', 'DELIVERY_EXCEPTION', 'DELIVERED', 'CANCELLED']);
const ACTIONS = new Set(STEPS.map((step) => step[1]));
const EVENT_CODES = new Map(STEPS.map((step) => [step[2], step[3]]));
for (const type of ['CANCELLED', 'RETURN_REQUESTED', 'RETURN_APPROVED',
  'RETURN_REJECTED', 'RETURN_RECEIVED']) EVENT_CODES.set(type, `ORDER_${type}`);
const DAY = 86_400_000;

class OrderError extends Error {
  constructor(code = 'invalid-argument') {
    super('Order request could not be completed.');
    this.code = code;
  }
}

function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some((key) => !keys.includes(key))) throw new OrderError();
  return value;
}
function id(value) {
  if (typeof value !== 'string' || !ID.test(value)) throw new OrderError();
  return value;
}
function iso(value) {
  if (typeof value !== 'string' || !UTC.test(value)
      || !Number.isFinite(Date.parse(value))
      || new Date(value).toISOString().slice(0, 19) !== value.slice(0, 19)) throw new OrderError();
  return value;
}
function page(value, kind) {
  const data = object(value ?? {}, kind === 'orders'
    ? ['status', 'returnState', 'placedFrom', 'placedBefore', 'limit', 'cursor'] : ['orderId', 'limit', 'cursor']);
  const limit = data.limit ?? 25;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25) throw new OrderError();
  if (data.cursor !== undefined && (typeof data.cursor !== 'string'
      || data.cursor.length < 3 || data.cursor.length > 2048)) throw new OrderError();
  if (kind === 'events') return { orderId: id(data.orderId), limit, cursor: data.cursor ?? null };
  if (data.status !== undefined && !STATUSES.has(data.status)) throw new OrderError();
  if (data.returnState !== undefined && !['REQUESTED', 'APPROVED',
    'REJECTED', 'RECEIVED'].includes(data.returnState)) throw new OrderError();
  if (data.status !== undefined && data.returnState !== undefined) throw new OrderError();
  if ((data.placedFrom === undefined) !== (data.placedBefore === undefined)) throw new OrderError();
  if (data.placedFrom !== undefined) {
    iso(data.placedFrom); iso(data.placedBefore);
    const duration = Date.parse(data.placedBefore) - Date.parse(data.placedFrom);
    if (duration <= 0 || duration > 366 * DAY) throw new OrderError();
  }
  return { status: data.status ?? null, returnState: data.returnState ?? null,
    placedFrom: data.placedFrom ?? null,
    placedBefore: data.placedBefore ?? null, limit, cursor: data.cursor ?? null };
}
function detail(value) { return { orderId: id(object(value, ['orderId']).orderId) }; }
function operationId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{10,128}$/.test(value)) throw new OrderError();
  return value;
}
function mutation(value) {
  const data = object(value, ['orderId', 'action', 'expectedRevision', 'operationId']);
  if (!ACTIONS.has(data.action) || !nonnegative(data.expectedRevision)) throw new OrderError();
  return { orderId: id(data.orderId), action: data.action,
    expectedRevision: data.expectedRevision, operationId: operationId(data.operationId) };
}
function reconciliation(value) {
  return { operationId: operationId(object(value, ['operationId']).operationId) };
}
function nonnegative(value) { return Number.isSafeInteger(value) && value >= 0; }
function positive(value) { return Number.isSafeInteger(value) && value > 0; }
function time(value) {
  if (!(value instanceof Timestamp)) throw new OrderError('failed-precondition');
  return value.toDate().toISOString();
}
function text(value, max) { return typeof value === 'string' && value.trim() && value.length <= max; }
function optionalText(value, max) { return value === undefined || value === null || (typeof value === 'string' && value.length <= max); }
function revision(value) {
  if (value === undefined) return 0;
  if (!nonnegative(value)) throw new OrderError('failed-precondition');
  return value;
}
function row(doc) {
  if (!doc?.exists || !ID.test(doc.id)) throw new OrderError('not-found');
  const d = doc.data();
  if (![1, 2].includes(d.schemaVersion) || !STATUSES.has(d.status)
      || d.currency !== 'INR' || typeof d.orderNumber !== 'string'
      || !/^TNX-[A-Z0-9-]{1,96}$/.test(d.orderNumber)
      || !ID.test(d.userId ?? '')) throw new OrderError('failed-precondition');
  const itemCount = positive(d.itemCount) ? d.itemCount : null;
  return { id: doc.id, orderNumber: d.orderNumber, status: d.status,
    schemaVersion: d.schemaVersion, placedAt: time(d.placedAt),
    totalMinor: nonnegative(d.totalMinor) ? d.totalMinor : null,
    currency: 'INR', itemCount, revision: revision(d.revision) };
}
function item(doc) {
  const d = doc.data();
  if (!ID.test(doc.id) || !ID.test(d.productId ?? '') || !ID.test(d.variantId ?? '')
      || !text(d.sku, 100) || !text(d.name, 200) || !positive(d.quantity)
      || !nonnegative(d.unitPriceMinor) || !nonnegative(d.unitMrpMinor)
      || !nonnegative(d.lineTotalMinor) || !nonnegative(d.discountMinor)
      || !optionalText(d.variantName, 200) || !optionalText(d.imageUrl, 2048)) {
    throw new OrderError('failed-precondition');
  }
  return { id: doc.id, productId: d.productId, variantId: d.variantId,
    sku: d.sku, name: d.name, variantName: d.variantName ?? null,
    quantity: d.quantity, unitPriceMinor: d.unitPriceMinor,
    unitMrpMinor: d.unitMrpMinor, lineTotalMinor: d.lineTotalMinor,
    imageUrl: d.imageUrl ?? null };
}
function detailProjection(doc, itemDocs) {
  const base = row(doc);
  const d = doc.data();
  if (itemDocs.length > 50) throw new OrderError('failed-precondition');
  const items = itemDocs.map(item);
  const requiredMoney = ['subtotalMinor', 'discountMinor', 'shippingMinor', 'taxMinor'];
  const validMoney = requiredMoney.every((key) => nonnegative(d[key])) && base.totalMinor !== null;
  const validIdentity = d.payment?.method === 'COD'
    && text(d.shippingAddress?.address, 500) && text(d.recipient?.name, 120)
    && optionalText(d.shippingAddress?.flatNo, 200)
    && optionalText(d.shippingAddress?.placeName, 200)
    && optionalText(d.shippingAddress?.addressType, 200)
    && optionalText(d.recipient?.phone, 20);
  const validItems = items.length >= 1 && items.length <= 50
    && items.reduce((sum, value) => sum + value.quantity, 0) === base.itemCount;
  const validLines = items.every((value, index) => {
    const original = itemDocs[index].data();
    const selling = value.unitPriceMinor * value.quantity;
    const catalogSaving = Math.max(0, value.unitMrpMinor - value.unitPriceMinor)
      * value.quantity;
    if (!Number.isSafeInteger(selling) || !Number.isSafeInteger(catalogSaving)
        || original.discountMinor !== catalogSaving) return false;
    if (d.schemaVersion === 1) return value.lineTotalMinor === selling;
    return original.pricingVersion === 2
      && nonnegative(original.baseSellingLineTotalMinor)
      && nonnegative(original.catalogMrpSavingsMinor)
      && nonnegative(original.promotionDiscountMinor)
      && nonnegative(original.couponDiscountMinor)
      && original.baseSellingLineTotalMinor === selling
      && original.catalogMrpSavingsMinor === catalogSaving
      && value.lineTotalMinor === selling - original.promotionDiscountMinor
        - original.couponDiscountMinor;
  });
  const validV1 = d.schemaVersion !== 1 || (items.reduce((sum, value) => sum + value.lineTotalMinor, 0)
    === d.subtotalMinor && items.reduce((sum, value, index) => sum + itemDocs[index].data().discountMinor, 0)
    === d.discountMinor);
  const validV2 = d.schemaVersion !== 2 || (d.pricingVersion === 2
    && ['baseSellingSubtotalMinor', 'catalogMrpSavingsMinor', 'promotionDiscountMinor',
      'couponDiscountMinor', 'effectiveSubtotalMinor'].every((key) => nonnegative(d[key]))
    && d.baseSellingSubtotalMinor === d.subtotalMinor
    && d.catalogMrpSavingsMinor === d.discountMinor
    && d.effectiveSubtotalMinor === d.totalMinor - d.shippingMinor - d.taxMinor
    && d.baseSellingSubtotalMinor - d.promotionDiscountMinor - d.couponDiscountMinor
      === d.effectiveSubtotalMinor
    && items.reduce((sum, value) => sum + value.lineTotalMinor, 0) === d.effectiveSubtotalMinor);
  const progressed = ['SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED'].includes(d.status);
  const shipmentValid = !progressed || (d.shipment?.schemaVersion === 1
    && d.shipment?.simulated === true
    && typeof d.shipment?.reference === 'string'
    && /^SIM-[A-F0-9]{16}$/.test(d.shipment.reference)
    && d.shipment.status === d.status
    && d.shipment.dispatchedAt instanceof Timestamp
    && (d.status === 'DELIVERED'
      ? d.shipment.deliveredAt instanceof Timestamp && d.deliveredAt instanceof Timestamp
      : d.shipment.deliveredAt == null && d.deliveredAt == null));
  const valid = Boolean(validMoney && validIdentity && validItems && validLines && validV1 && validV2
    && shipmentValid
    && d.updatedAt instanceof Timestamp
    && (d.status !== 'CONFIRMED' || (d.lastEventId == null && d.lifecycleUpdatedAt == null
      && d.packedAt == null && d.shippedAt == null && d.deliveredAt == null
      && d.deliveryExceptionAt == null && d.cancelledAt == null
      && d.cancellationRequestId == null))
    && (d.status === 'CONFIRMED' || (typeof d.lastEventId === 'string'
      && /^evt_[a-f0-9]{32}$/.test(d.lastEventId)
      && d.lifecycleUpdatedAt instanceof Timestamp))
    && d.totalMinor === d.subtotalMinor + d.shippingMinor + d.taxMinor
      - (d.schemaVersion === 2 ? d.promotionDiscountMinor + d.couponDiscountMinor : 0));
  const actions = allowedActions({ status: d.status, revision: base.revision,
    cancelledAt: d.cancelledAt, cancellationRequestId: d.cancellationRequestId,
    lastEventId: d.lastEventId, returnState: d.returnState }, valid);
  const readOnlyReason = actions.length ? null : 'ORDER_NOT_ELIGIBLE';
  const address = validIdentity ? { address: d.shippingAddress.address,
    flatNo: d.shippingAddress.flatNo ?? null, placeName: d.shippingAddress.placeName ?? null,
    addressType: d.shippingAddress.addressType ?? null } : null;
  const recipient = validIdentity ? { name: d.recipient.name, phone: d.recipient.phone ?? null } : null;
  const shipment = shipmentValid && progressed ? {
    schemaVersion: 1, simulated: true, reference: d.shipment.reference, status: d.shipment.status,
    dispatchedAt: time(d.shipment.dispatchedAt),
    deliveredAt: d.shipment.deliveredAt instanceof Timestamp
      ? time(d.shipment.deliveredAt) : null,
  } : null;
  const resolution = d.returnState ? {
    state: d.returnState,
    requestedAt: d.returnRequestedAt instanceof Timestamp ? time(d.returnRequestedAt) : null,
    decidedAt: d.returnDecidedAt instanceof Timestamp ? time(d.returnDecidedAt) : null,
    receivedAt: d.returnReceivedAt instanceof Timestamp ? time(d.returnReceivedAt) : null,
    reasonCode: d.returnReasonCode ?? null,
    restocked: d.returnRestocked === true,
  } : null;
  const refund = d.simulatedRefund?.schemaVersion === 1
    ? { schemaVersion: 1, simulated: true,
      id: d.simulatedRefund.id,
      status: d.simulatedRefund.status,
      eligibleMinor: d.simulatedRefund.eligibleMinor,
      processedMinor: 0, currency: 'INR' } : null;
  const cancellation = d.status === 'CANCELLED' && d.cancelledAt instanceof Timestamp
    ? { cancelledAt: time(d.cancelledAt), reasonCode: d.cancellationReasonCode ?? null }
    : null;
  return { order: { ...base, userId: d.userId,
    subtotalMinor: nonnegative(d.subtotalMinor) ? d.subtotalMinor : null,
    discountMinor: nonnegative(d.discountMinor) ? d.discountMinor : null,
    shippingMinor: nonnegative(d.shippingMinor) ? d.shippingMinor : null,
    taxMinor: nonnegative(d.taxMinor) ? d.taxMinor : null,
    paymentMethod: d.payment?.method === 'COD' ? 'COD' : null,
    couponDiscountMinor: d.schemaVersion === 2 && nonnegative(d.couponDiscountMinor)
      ? d.couponDiscountMinor : null,
    promotionDiscountMinor: d.schemaVersion === 2 && nonnegative(d.promotionDiscountMinor)
      ? d.promotionDiscountMinor : null,
    shippingAddress: address, recipient,
    updatedAt: d.updatedAt instanceof Timestamp ? time(d.updatedAt) : null,
    ...(shipment ? { shipment } : {}),
    ...(resolution ? { returnRequest: resolution } : {}),
    ...(cancellation ? { cancellation } : {}),
    ...(refund ? { simulatedRefund: refund } : {}) },
  items, allowedActions: actions, readOnlyReason, validForMutation: valid };
}
function event(doc, orderId) {
  if (!doc?.exists || !ID.test(doc.id)) throw new OrderError('failed-precondition');
  const d = doc.data();
  if (Object.keys(d).sort().join(',') !== 'occurredAt,orderId,schemaVersion,sequence,summaryCode,type'
      || d.schemaVersion !== 1 || d.orderId !== orderId || !positive(d.sequence)
      || !EVENT_CODES.has(d.type) || d.summaryCode !== EVENT_CODES.get(d.type)) {
    throw new OrderError('failed-precondition');
  }
  return { eventId: doc.id, orderId, sequence: d.sequence,
    type: d.type, summaryCode: d.summaryCode, occurredAt: time(d.occurredAt) };
}
function validateEventHistory(order, docs, orderId) {
  if (docs.length > 8 || docs.length !== order.revision) throw new OrderError('failed-precondition');
  const events = docs.map((doc) => ({ id: doc.id, value: event(doc, orderId) }))
    .sort((a, b) => a.value.sequence - b.value.sequence);
  let status = 'CONFIRMED'; let returnState = null;
  for (let index = 0; index < events.length; index += 1) {
    const type = events[index].value.type;
    if (events[index].value.sequence !== index + 1) throw new OrderError('failed-precondition');
    const step = STEPS.find((candidate) => candidate[0] === status && candidate[2] === type);
    if (step && returnState === null) status = type;
    else if (type === 'CANCELLED' && ['CONFIRMED', 'PACKED'].includes(status)
        && returnState === null) status = type;
    else if (type === 'RETURN_REQUESTED' && status === 'DELIVERED' && returnState === null)
      returnState = 'REQUESTED';
    else if (type === 'RETURN_APPROVED' && returnState === 'REQUESTED')
      returnState = 'APPROVED';
    else if (type === 'RETURN_REJECTED' && returnState === 'REQUESTED')
      returnState = 'REJECTED';
    else if (type === 'RETURN_RECEIVED' && returnState === 'APPROVED')
      returnState = 'RECEIVED';
    else throw new OrderError('failed-precondition');
  }
  if (status !== order.status || (order.returnState ?? null) !== returnState
      || (events.at(-1)?.id ?? null) !== (order.lastEventId ?? null))
    throw new OrderError('failed-precondition');
  return events;
}
module.exports = { OrderError, id, page, detail, mutation, reconciliation,
  row, detailProjection, event, validateEventHistory, revision };
