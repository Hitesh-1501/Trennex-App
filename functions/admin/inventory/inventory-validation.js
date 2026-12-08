'use strict';

const REASONS = Object.freeze(['RECEIPT', 'DAMAGE', 'RETURN', 'COUNT_CORRECTION',
  'TRANSFER', 'OTHER']);
class InventoryError extends Error {
  constructor(code = 'invalid-argument') { super(code); this.code = code; }
}
function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some((key) => !keys.includes(key))) throw new InventoryError();
  return value;
}
function identifier(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new InventoryError();
  }
  return value;
}
function listInput(value) {
  const data = object(value, ['productId', 'skuPrefix', 'productPrefix', 'active',
    'stockState', 'limit', 'cursor']);
  if (data.productId !== undefined) identifier(data.productId);
  if (data.skuPrefix !== undefined && (typeof data.skuPrefix !== 'string'
      || !/^[A-Z0-9][A-Z0-9_-]{0,79}$/.test(data.skuPrefix))) throw new InventoryError();
  if (data.productPrefix !== undefined && (typeof data.productPrefix !== 'string'
      || !/^[a-z0-9][a-z0-9 -]{0,79}$/.test(data.productPrefix))) {
    throw new InventoryError();
  }
  if (data.active !== undefined && typeof data.active !== 'boolean') throw new InventoryError();
  if (data.stockState !== undefined && !['IN_STOCK', 'LOW_STOCK',
    'OUT_OF_STOCK'].includes(data.stockState)) throw new InventoryError();
  const limit = data.limit ?? 25;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25) throw new InventoryError();
  if (data.cursor !== undefined && (typeof data.cursor !== 'string'
      || !data.cursor.length || data.cursor.length > 2048)) throw new InventoryError();
  return { ...data, limit };
}
function getInput(value) {
  const data = object(value, ['variantId']);
  identifier(data.variantId);
  return data;
}
function movementInput(value) {
  const data = object(value, ['variantId', 'limit', 'cursor']);
  identifier(data.variantId);
  const limit = data.limit ?? 25;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25) throw new InventoryError();
  if (data.cursor !== undefined && (typeof data.cursor !== 'string'
      || !data.cursor.length || data.cursor.length > 2048)) throw new InventoryError();
  return { ...data, limit };
}
function adjustInput(value) {
  const data = object(value, ['variantId', 'expectedRevision', 'operationId',
    'mode', 'deltaOnHand', 'targetOnHand', 'reasonCode', 'note']);
  identifier(data.variantId);
  identifier(data.operationId);
  if (!Number.isSafeInteger(data.expectedRevision) || data.expectedRevision < 0
      || !['DELTA', 'SET'].includes(data.mode) || !REASONS.includes(data.reasonCode)) {
    throw new InventoryError();
  }
  if (data.mode === 'DELTA') {
    if (!Number.isSafeInteger(data.deltaOnHand) || data.deltaOnHand === 0
        || data.targetOnHand !== undefined) throw new InventoryError();
    if ((data.deltaOnHand > 0 && data.reasonCode === 'DAMAGE')
        || (data.deltaOnHand < 0 && ['RECEIPT', 'RETURN'].includes(data.reasonCode))
        || data.reasonCode === 'COUNT_CORRECTION') throw new InventoryError();
  } else if (!Number.isSafeInteger(data.targetOnHand) || data.targetOnHand < 0
      || data.deltaOnHand !== undefined) throw new InventoryError();
  if (data.mode === 'SET' && !['COUNT_CORRECTION', 'OTHER'].includes(data.reasonCode)) {
    throw new InventoryError();
  }
  if (data.note !== undefined && (typeof data.note !== 'string' || data.note.length > 200
      || /[\u0000-\u001f\\]/.test(data.note))) throw new InventoryError();
  return { ...data, note: data.note?.trim() ?? '' };
}
function operationInput(value) {
  const data = object(value, ['operationId']);
  identifier(data.operationId);
  return data;
}
module.exports = { REASONS, InventoryError, identifier, listInput, getInput,
  movementInput, adjustInput, operationInput };
