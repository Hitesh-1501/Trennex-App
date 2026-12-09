'use strict';

const { FieldPath, Timestamp } = require('firebase-admin/firestore');
const { quantities } = require('./inventory-model');
const { InventoryError } = require('./inventory-validation');

const PAGE_SIZE = 50;
const CHECKPOINT = 'inventoryMigration/c5';
async function inspectPage(db, cursor = '') {
  if (cursor && !/^[A-Za-z0-9_-]{1,128}$/.test(cursor)) throw new InventoryError();
  let query = db.collection('inventory').orderBy(FieldPath.documentId());
  if (cursor) query = query.startAfter(cursor);
  const snap = await query.limit(PAGE_SIZE + 1).get();
  const docs = snap.docs.slice(0, PAGE_SIZE);
  const issues = [];
  let missingRevision = 0;
  for (const doc of docs) {
    try {
      const stock = quantities(doc.data(), doc.id);
      if (stock.revision === 0) missingRevision += 1;
      const variant = await db.doc(`products/${stock.productId}`)
        .collection('variants').doc(doc.id).get();
      if (!variant.exists || variant.get('productId') !== stock.productId) {
        issues.push(`${doc.id}: missing or mismatched variant`);
      }
    } catch { issues.push(`${doc.id}: invalid quantity invariant or metadata`); }
  }
  return { scanned: docs.length, missingRevision, issues,
    nextCursor: snap.size > PAGE_SIZE ? docs.at(-1).id : null };
}
async function backfillPage(db, { projectId, apply = false, confirmation = '',
  inspectCursor = '' } = {}) {
  if (projectId !== 'trennex-staging-ebbeb' && projectId !== 'demo-trennex') {
    throw new InventoryError('permission-denied');
  }
  if (apply && confirmation !== `BACKFILL-INVENTORY-REVISION:${projectId}`) {
    throw new InventoryError('permission-denied');
  }
  const checkpointRef = db.doc(CHECKPOINT);
  const checkpoint = await checkpointRef.get();
  const cursor = !apply && inspectCursor ? inspectCursor
    : checkpoint.exists ? checkpoint.get('cursor') ?? '' : '';
  const report = await inspectPage(db, cursor);
  if (report.issues.length || !apply) return { ...report, cursor, applied: 0,
    mode: apply ? 'HELD' : 'DRY_RUN' };
  let applied = 0;
  let query = db.collection('inventory').orderBy(FieldPath.documentId());
  if (cursor) query = query.startAfter(cursor);
  const snap = await query.limit(PAGE_SIZE).get();
  for (const doc of snap.docs) {
    const changed = await db.runTransaction(async (tx) => {
      const current = await tx.get(doc.ref);
      if (!current.exists) throw new InventoryError('failed-precondition');
      const stock = quantities(current.data(), doc.id);
      if (stock.revision > 0) return false;
      tx.update(doc.ref, { revision: 1 });
      return true;
    });
    if (changed) applied += 1;
  }
  // A crash before this checkpoint repeats the page. Revision writes are idempotent;
  // checkout and adjustments serialize on each document during the transition.
  await checkpointRef.set({ schemaVersion: 1, cursor: snap.docs.at(-1)?.id ?? cursor,
    complete: !report.nextCursor, updatedAt: Timestamp.now() }, { merge: true });
  return { ...report, cursor, applied, mode: 'APPLIED' };
}
module.exports = { PAGE_SIZE, CHECKPOINT, inspectPage, backfillPage };
