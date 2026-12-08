'use strict';

const { createHash } = require('node:crypto');
const { quantities, } = require('./inventory-model');
const { InventoryError } = require('./inventory-validation');

function sold(data, variantId, productId, quantity) {
  const before = quantities(data, variantId);
  if (before.productId !== productId || !Number.isSafeInteger(quantity)
      || quantity < 1 || before.available < quantity || before.onHand < quantity) {
    throw new InventoryError('failed-precondition');
  }
  if (!Number.isSafeInteger(before.revision + 1)) throw new InventoryError('failed-precondition');
  return { before, after: { onHand: before.onHand - quantity,
    available: before.available - quantity, revision: before.revision + 1 } };
}
function movementId(uid, requestId, variantId) {
  return `chk_${createHash('sha256').update(`${uid}:${requestId}:${variantId}`)
    .digest('hex').slice(0, 24)}`;
}
module.exports = { sold, movementId };
