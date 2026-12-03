'use strict';

const { createHash } = require('node:crypto');
const { CatalogError } = require('./catalog-validation');

const KEY_KINDS = Object.freeze(['categorySlug', 'categoryName', 'brandSlug', 'brandName',
  'productSlug', 'legacyId', 'variantSku', 'variantId']);

function keyPath(kind, value) {
  if (!KEY_KINDS.includes(kind) || typeof value !== 'string' || !value.length) {
    throw new CatalogError('invalid-argument');
  }
  return `catalogReservations/${kind}_${createHash('sha256').update(value).digest('hex')}`;
}

function categoryKeys(slug, normalized, parentId) {
  return [['categorySlug', slug], ['categoryName', `${parentId || '@root'}:${normalized}`]];
}

function brandKeys(slug, normalized) {
  return [['brandSlug', slug], ['brandName', normalized]];
}

async function reserve(tx, db, kind, value, targetPath, now) {
  const ref = db.doc(keyPath(kind, value));
  const snapshot = await tx.get(ref);
  if (snapshot.exists) {
    const existing = snapshot.data();
    if (existing.kind !== kind || existing.value !== value || existing.targetPath !== targetPath) {
      throw new CatalogError('already-exists');
    }
    return null;
  }
  return { ref, data: { kind, value, targetPath, createdAt: now } };
}

module.exports = { KEY_KINDS, keyPath, categoryKeys, brandKeys, reserve };
