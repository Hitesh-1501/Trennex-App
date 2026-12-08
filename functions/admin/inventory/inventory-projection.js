'use strict';

const { availability } = require('./inventory-model');
const { InventoryError } = require('./inventory-validation');

// Eventually consistent Android display hint. Checkout always reads inventory
// inside its own transaction and never trusts this projection for stock checks.
async function refreshProductAvailability(db, productId) {
  if (typeof productId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(productId)) {
    throw new InventoryError('invalid-argument');
  }
  return db.runTransaction(async (tx) => {
    const productRef = db.doc(`products/${productId}`);
    const product = await tx.get(productRef);
    if (!product.exists) return { state: 'MISSING_PRODUCT' };
    const variants = await tx.get(productRef.collection('variants')
      .where('active', '==', true).limit(51));
    if (variants.size > 50) throw new InventoryError('resource-exhausted');
    const inventory = new Map();
    for (const variant of variants.docs) {
      const stock = await tx.get(db.doc(`inventory/${variant.id}`));
      if (!stock.exists) throw new InventoryError('failed-precondition');
      inventory.set(variant.id, stock.data());
    }
    const value = availability(variants.docs.map((doc) => ({ id: doc.id,
      active: true })), inventory);
    if (product.get('availability') !== value) tx.update(productRef, { availability: value });
    return { state: 'READY', availability: value };
  });
}
module.exports = { refreshProductAvailability };
