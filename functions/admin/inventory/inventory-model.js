'use strict';

const { InventoryError } = require('./inventory-validation');

function quantities(data, variantId) {
  if (!data || data.variantId !== variantId || typeof data.productId !== 'string'
      || !Number.isSafeInteger(data.onHand) || data.onHand < 0
      || !Number.isSafeInteger(data.reserved) || data.reserved < 0
      || !Number.isSafeInteger(data.available) || data.available < 0
      || data.onHand < data.reserved || data.available !== data.onHand - data.reserved
      || !Number.isSafeInteger(data.lowStockThreshold) || data.lowStockThreshold < 0
      || data.lowStockThreshold > 100
      || (data.revision !== undefined && (!Number.isSafeInteger(data.revision)
        || data.revision < 1))) throw new InventoryError('failed-precondition');
  return { ...data, revision: data.revision ?? 0 };
}
function adjust(before, input) {
  if (before.revision !== input.expectedRevision) throw new InventoryError('aborted');
  const onHand = input.mode === 'DELTA'
    ? before.onHand + input.deltaOnHand : input.targetOnHand;
  if (!Number.isSafeInteger(onHand) || onHand < before.reserved || onHand === before.onHand) {
    throw new InventoryError('failed-precondition');
  }
  const revision = before.revision + 1;
  if (!Number.isSafeInteger(revision)) throw new InventoryError('failed-precondition');
  return { onHand, reserved: before.reserved, available: onHand - before.reserved,
    lowStockThreshold: before.lowStockThreshold, revision,
    deltaOnHand: onHand - before.onHand,
    kind: input.mode === 'SET' ? 'CORRECTION'
      : onHand > before.onHand ? 'RECEIPT' : 'REMOVAL' };
}
function stockState(data) {
  return data.available === 0 ? 'OUT_OF_STOCK'
    : data.available <= data.lowStockThreshold ? 'LOW_STOCK' : 'IN_STOCK';
}
function availability(variants, inventory) {
  let total = 0;
  for (const variant of variants) {
    if (!variant.active) continue;
    const stock = quantities(inventory.get(variant.id), variant.id);
    total += stock.available;
    if (!Number.isSafeInteger(total)) throw new InventoryError('failed-precondition');
  }
  return total > 10 ? 'IN_STOCK' : total > 0 ? 'LOW_STOCK' : 'OUT_OF_STOCK';
}
module.exports = { quantities, adjust, stockState, availability };
