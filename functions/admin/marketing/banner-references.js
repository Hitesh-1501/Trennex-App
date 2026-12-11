'use strict';

// Narrow read-only contract for catalog and media archive transactions.
// A saturated bounded query blocks archival rather than risking a missed reference.
const LIMIT = 100;
async function hasActiveReference(tx, db, field, value, type) {
  const snap = await tx.get(db.collection('marketingBanners').where(field, '==', value).limit(LIMIT + 1));
  if (snap.size > LIMIT) return true;
  return snap.docs.some((doc) => {
    const data = doc.data();
    return data.schemaVersion === 2 && data.status === 'PUBLISHED' && data.active === true
      && (!type || data.destination?.type === type);
  });
}
const hasActiveDestination = (tx, db, type, id) =>
  hasActiveReference(tx, db, 'destination.id', id, type);
const hasActiveMedia = (tx, db, assetId) =>
  hasActiveReference(tx, db, 'mediaAssetId', assetId);

module.exports = { hasActiveDestination, hasActiveMedia };
