'use strict';

const { createHash } = require('node:crypto');
const { FieldPath, Timestamp } = require('firebase-admin/firestore');
const { CatalogError } = require('./catalog-validation');
const { reserve } = require('./catalog-keys');
const { encodeCursor, decodeCursor } = require('./catalog-cursor');
const { validRevision, openMutation, recordMutation } = require('./catalog-repository');
const { approvedImage, variantAfter, publishable } = require('./catalog-lifecycle');
const { resolveApproved } = require('../media/media-repository');
const { MAX_VARIANTS, variantState } = require('./product-repository');
const reviewFence = require('../reviews/review-fence');

function variantIdFor(uid, operationId) {
  return `var_${createHash('sha256').update(`${uid}:${operationId}`).digest('hex').slice(0, 20)}`;
}

function summary(id, data) {
  return { id, productId: data.productId, sku: data.sku, name: data.name,
    attributes: data.attributes ?? {}, priceMinor: data.priceMinor, mrpMinor: data.mrpMinor,
    active: data.active, sortOrder: data.sortOrder, revision: data.revision,
    image: data.image ? approvedImage(data.image) : null };
}

function detail(id, data) {
  return summary(id, data);
}

async function listVariants(db, options, session) {
  const collection = db.doc(`products/${options.productId}`).collection('variants');
  const parent = await db.doc(`products/${options.productId}`).get();
  if (!parent.exists) throw new CatalogError('not-found');
  validRevision(parent.data());
  let query = collection;
  if (options.active !== undefined) query = query.where('active', '==', options.active);
  query = query.orderBy('sortOrder').orderBy(FieldPath.documentId());
  const cursor = decodeCursor('variant', options, session);
  if (cursor) {
    const position = await collection.doc(cursor.id).get();
    if (!position.exists || position.data().sortOrder !== cursor.position
        || (options.active !== undefined && position.data().active !== options.active)) {
      throw new CatalogError('invalid-argument');
    }
    query = query.startAfter(cursor.position, cursor.id);
  }
  const snap = await query.limit(options.limit + 1).get();
  const docs = snap.docs.slice(0, options.limit);
  const items = docs.map((doc) => { validRevision(doc.data()); return summary(doc.id, doc.data()); });
  const result = { items };
  if (snap.size > options.limit && docs.length) {
    const last = docs.at(-1);
    result.nextCursor = encodeCursor('variant', options, session,
      { position: last.get('sortOrder'), id: last.id });
  }
  return result;
}

async function getVariant(db, input) {
  const parent = await db.doc(`products/${input.productId}`).get();
  if (!parent.exists) throw new CatalogError('not-found');
  validRevision(parent.data());
  const snap = await parent.ref.collection('variants').doc(input.variantId).get();
  if (!snap.exists) throw new CatalogError('not-found');
  validRevision(snap.data());
  return { variant: detail(snap.id, snap.data()) };
}

async function mutateVariant(db, session, action, input, bucket) {
  const id = input.variantId ?? variantIdFor(session.uid, input.operationId);
  const productRef = db.doc(`products/${input.productId}`);
  const variantRef = productRef.collection('variants').doc(id);
  const inventoryRef = db.doc(`inventory/${id}`);
  return db.runTransaction(async (tx) => {
    const opened = await openMutation(tx, db, session, 'variant', action, input,
      input.variantId ? id : undefined);
    if (opened.replay) return opened.replay;
    const [productSnap, variantSnap] = await Promise.all([tx.get(productRef), tx.get(variantRef)]);
    if (!productSnap.exists) throw new CatalogError('not-found');
    const product = productSnap.data();
    validRevision(product);
    if (product.productType === 'SIMPLE') throw new CatalogError('failed-precondition');
    if (product.status === 'ARCHIVED') throw new CatalogError('failed-precondition');
    const before = variantSnap.exists ? variantSnap.data() : null;
    if (action === 'SAVE' && !input.variantId ? variantSnap.exists : !variantSnap.exists) {
      throw new CatalogError(variantSnap.exists ? 'already-exists' : 'not-found');
    }
    if (before) {
      validRevision(before);
      if (before.revision !== input.expectedRevision) throw new CatalogError('aborted');
    }
    const now = Timestamp.now();
    let after;
    const planned = [];
    let newInventory;
    if (action === 'SAVE') {
      const patch = { ...input.patch };
      if (patch.approvedMediaRef) {
        const sourceRef = db.doc(`products/${patch.approvedMediaRef.sourceProductId}`);
        const source = patch.approvedMediaRef.sourceVariantId
          ? await tx.get(sourceRef.collection('variants').doc(patch.approvedMediaRef.sourceVariantId))
          : await tx.get(sourceRef);
        if (!source.exists) throw new CatalogError('failed-precondition');
        patch.media = approvedImage(patch.approvedMediaRef.sourceVariantId
          ? source.data().image : source.data().thumbnail);
        delete patch.approvedMediaRef;
      }
      if (patch.approvedMediaAssetId) {
        try {
          patch.media = await resolveApproved(tx, db, bucket, patch.approvedMediaAssetId);
          delete patch.approvedMediaAssetId;
        } catch { throw new CatalogError('failed-precondition'); }
      }
      after = variantAfter(before, patch, input.productId, now);
      if (!after.sku || !after.name) throw new CatalogError('failed-precondition');
      if (!before) {
        const existingInventory = await tx.get(inventoryRef);
        if (existingInventory.exists) throw new CatalogError('already-exists');
        newInventory = { schemaVersion: 1, productId: input.productId, variantId: id,
          onHand: 0, reserved: 0, available: 0, lowStockThreshold: 5,
          revision: 1, updatedAt: now };
      }
      for (const [kind, value] of [['variantId', id], ['variantSku', after.sku]]) {
        const reservation = await reserve(tx, db, kind, value, variantRef.path, now);
        if (reservation) planned.push(reservation);
      }
    } else {
      if (before.active === input.active) throw new CatalogError('failed-precondition');
      after = { ...before, active: input.active, revision: before.revision + 1, updatedAt: now };
    }
    const replacement = { id, ...after, ...(newInventory ? { newInventory } : {}) };
    const state = await variantState(tx, db, input.productId, replacement);
    const parentAfter = { ...product, ...state.derived,
      revision: product.revision + 1, updatedAt: now };
    if (product.status === 'ACTIVE') publishable(parentAfter, state.activeCount);
    const response = { variant: detail(id, after), productRevision: parentAfter.revision };
    const globalReviewFence = await reviewFence.readGlobal(tx, db, input.productId);
    for (const reservation of planned) tx.create(reservation.ref, reservation.data);
    if (newInventory) tx.create(inventoryRef, newInventory);
    tx.set(variantRef, after);
    tx.set(productRef, parentAfter);
    reviewFence.bumpGlobal(tx, globalReviewFence);
    recordMutation(tx, db, session, 'variant', action, input, opened.requestHash,
      id, before, after, response);
    return response;
  });
}

module.exports = { variantIdFor, summary, detail, listVariants, getVariant, mutateVariant };
