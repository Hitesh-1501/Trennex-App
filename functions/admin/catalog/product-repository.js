'use strict';

const { createHash } = require('node:crypto');
const { FieldPath, Timestamp } = require('firebase-admin/firestore');
const { CatalogError, normalizedName } = require('./catalog-validation');
const { keyPath, reserve } = require('./catalog-keys');
const { encodeCursor, decodeCursor } = require('./catalog-cursor');
const { MIGRATION, validRevision, openMutation, recordMutation } = require('./catalog-repository');
const { mediaFromProduct, productAfter, derivedFromVariants, publishable } = require('./catalog-lifecycle');
const { resolveApproved } = require('../media/media-repository');
const { hasActiveDestination } = require('../marketing/banner-references');
const reviewFence = require('../reviews/review-fence');

const MAX_VARIANTS = 50;
const COUNTER = 'catalogCounters/legacyId';

function productIdFor(uid, operationId) {
  return `prd_${createHash('sha256').update(`${uid}:${operationId}`).digest('hex').slice(0, 20)}`;
}

function defaultVariantIdFor(productId) {
  return `var_${createHash('sha256').update(`${productId}:default`).digest('hex').slice(0, 20)}`;
}

function timestamp(value) {
  return value instanceof Timestamp ? value.toDate().toISOString() : null;
}

function summary(id, data) {
  return { id, legacyId: data.legacyId, name: data.name, status: data.status,
    productType: data.productType ?? 'VARIABLE',
    categoryId: data.categoryId ?? null, brandId: data.brandId ?? null,
    minPriceMinor: data.minPriceMinor ?? null, thumbnail: data.thumbnail ?? null,
    updatedAt: timestamp(data.updatedAt), revision: data.revision };
}

function detail(id, data) {
  return { ...summary(id, data), slug: data.slug,
    simpleVariant: data.productType === 'SIMPLE' ? {
      id: data.defaultVariantId, sku: data.simpleSku,
      priceMinor: data.simplePriceMinor, mrpMinor: data.simpleMrpMinor,
    } : null,
    shortDescription: data.shortDescription ?? '', description: data.description ?? '',
    tags: data.tags ?? [], specifications: data.specifications ?? {},
    shippingInformation: data.shippingInformation ?? '',
    warrantyInformation: data.warrantyInformation ?? '', returnPolicy: data.returnPolicy ?? '',
    images: data.images ?? [], featured: data.featured ?? false,
    newArrival: data.newArrival ?? false, sortOrder: data.sortOrder ?? 0,
    maxPriceMinor: data.maxPriceMinor ?? null, minMrpMinor: data.minMrpMinor ?? null,
    discountPercent: data.discountPercent ?? 0, availability: data.availability ?? 'OUT_OF_STOCK',
    publishedAt: timestamp(data.publishedAt) };
}

function positionFor(data, order) {
  if (order === 'nameAsc') return data.normalizedName;
  const stamp = data.updatedAt;
  if (!(stamp instanceof Timestamp)) throw new CatalogError('failed-precondition');
  return `${stamp.seconds}:${stamp.nanoseconds}`;
}

function fromPosition(position, order) {
  if (order === 'nameAsc') return position;
  const match = /^(\d+):(\d{1,9})$/.exec(position);
  if (!match) throw new CatalogError('invalid-argument');
  return new Timestamp(Number(match[1]), Number(match[2]));
}

async function listProducts(db, options, session) {
  let query = db.collection('products');
  if (options.status) query = query.where('status', '==', options.status);
  if (options.categoryId) query = query.where('categoryId', '==', options.categoryId);
  if (options.brandId) query = query.where('brandId', '==', options.brandId);
  if (options.searchPrefix) query = query.where('normalizedName', '>=', options.searchPrefix)
    .where('normalizedName', '<', `${options.searchPrefix}\uf8ff`);
  const field = options.order === 'nameAsc' ? 'normalizedName' : 'updatedAt';
  const direction = options.order === 'nameAsc' ? 'asc' : 'desc';
  query = query.orderBy(field, direction).orderBy(FieldPath.documentId(), direction);
  const cursor = decodeCursor('product', options, session);
  if (cursor) {
    const snap = await db.doc(`products/${cursor.id}`).get();
    const data = snap.data();
    if (!snap.exists || positionFor(data, options.order) !== cursor.position
        || (options.status && data.status !== options.status)
        || (options.categoryId && data.categoryId !== options.categoryId)
        || (options.brandId && data.brandId !== options.brandId)
        || (options.searchPrefix && !data.normalizedName?.startsWith(options.searchPrefix))) {
      throw new CatalogError('invalid-argument');
    }
    query = query.startAfter(fromPosition(cursor.position, options.order), cursor.id);
  }
  const snap = await query.limit(options.limit + 1).get();
  const docs = snap.docs.slice(0, options.limit);
  const items = docs.map((doc) => { validRevision(doc.data()); return summary(doc.id, doc.data()); });
  const result = { items };
  if (snap.size > options.limit && docs.length) {
    const last = docs.at(-1);
    result.nextCursor = encodeCursor('product', options, session,
      { position: positionFor(last.data(), options.order), id: last.id });
  }
  return result;
}

async function getProduct(db, input) {
  const snap = await db.doc(`products/${input.productId}`).get();
  if (!snap.exists) throw new CatalogError('not-found');
  validRevision(snap.data());
  return { product: detail(snap.id, snap.data()) };
}

async function references(tx, db, product, requiredActive) {
  const refs = [];
  if (product.categoryId) refs.push(db.doc(`categories/${product.categoryId}`));
  if (product.brandId) refs.push(db.doc(`brands/${product.brandId}`));
  const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));
  if (snaps.some((snap) => !snap.exists || (requiredActive && !snap.data().active))) {
    throw new CatalogError('failed-precondition');
  }
  const category = snaps.find((snap) => snap.ref.path === `categories/${product.categoryId}`);
  if (requiredActive && (!category || category.data().parentId !== null)) {
    throw new CatalogError('failed-precondition');
  }
}

async function variantState(tx, db, productId, replacement) {
  const productRef = db.doc(`products/${productId}`);
  const snap = await tx.get(productRef.collection('variants').limit(MAX_VARIANTS + 1));
  if (snap.size > MAX_VARIANTS || (replacement && !snap.docs.some((doc) => doc.id === replacement.id)
      && snap.size >= MAX_VARIANTS)) throw new CatalogError('resource-exhausted');
  const variants = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  if (variants.some((item) => item.productId !== productId)) {
    throw new CatalogError('failed-precondition');
  }
  if (replacement) {
    const index = variants.findIndex((item) => item.id === replacement.id);
    if (index < 0) variants.push(replacement);
    else variants[index] = replacement;
  }
  const active = variants.filter((variant) => variant.active);
  const inventory = new Map();
  for (const item of active) {
    if (replacement && replacement.id === item.id && replacement.newInventory) {
      inventory.set(item.id, replacement.newInventory);
    } else {
      const stock = await tx.get(db.doc(`inventory/${item.id}`));
      if (stock.exists) inventory.set(item.id, stock.data());
    }
  }
  return { variants, activeCount: active.length, derived: derivedFromVariants(variants, inventory) };
}

async function archiveDependencies(tx, db, id) {
  const [banner, curated, marketingBanner] = await Promise.all([
    tx.get(db.collection('banners').where('active', '==', true)
      .where('actionType', '==', 'PRODUCT').where('actionValue', '==', id).limit(1)),
    tx.get(db.collectionGroup('items').where('active', '==', true)
      .where('productId', '==', id).limit(1)),
    hasActiveDestination(tx, db, 'PRODUCT', id),
  ]);
  if (!banner.empty || !curated.empty || marketingBanner) throw new CatalogError('failed-precondition');
}

async function mutateProduct(db, session, action, input, bucket) {
  const id = input.productId ?? productIdFor(session.uid, input.operationId);
  const ref = db.doc(`products/${id}`);
  return db.runTransaction(async (tx) => {
    const opened = await openMutation(tx, db, session, 'product', action, input,
      input.productId ? id : undefined);
    if (opened.replay) return opened.replay;
    const snap = await tx.get(ref);
    const before = snap.exists ? snap.data() : null;
    if (action === 'SAVE' && !input.productId ? snap.exists : !snap.exists) {
      throw new CatalogError(snap.exists ? 'already-exists' : 'not-found');
    }
    if (before) {
      validRevision(before);
      if (before.revision !== input.expectedRevision) throw new CatalogError('aborted');
    }
    const now = Timestamp.now();
    let after;
    const planned = [];
    let counter;
    let defaultVariant;
    let defaultInventory;
    let defaultVariantRef;
    let defaultInventoryRef;
    let simpleState;
    if (action === 'SAVE') {
      if (before?.status === 'ARCHIVED') throw new CatalogError('failed-precondition');
      const patch = { ...input.patch };
      const type = before?.productType ?? (before ? 'VARIABLE' : patch.productType ?? 'VARIABLE');
      if (before && patch.productType !== undefined && patch.productType !== type) {
        throw new CatalogError('failed-precondition');
      }
      if (patch.simpleVariant && type !== 'SIMPLE') throw new CatalogError('failed-precondition');
      if (type === 'SIMPLE') {
        const variantId = before?.defaultVariantId ?? defaultVariantIdFor(id);
        defaultVariantRef = ref.collection('variants').doc(variantId);
        defaultInventoryRef = db.doc(`inventory/${variantId}`);
        const [variantSnap, inventorySnap] = await Promise.all([
          tx.get(defaultVariantRef), tx.get(defaultInventoryRef),
        ]);
        if (before && (!variantSnap.exists || !inventorySnap.exists)) {
          throw new CatalogError('failed-precondition');
        }
        if (!before && (variantSnap.exists || inventorySnap.exists)) {
          throw new CatalogError('already-exists');
        }
        if (patch.simpleVariant) {
          const next = patch.simpleVariant;
          const prior = variantSnap.data();
          defaultVariant = { ...(prior || {}), schemaVersion: 1, productId: id,
            sku: next.sku, name: 'Default', attributes: {},
            priceMinor: next.priceMinor, mrpMinor: next.mrpMinor, currency: 'INR',
            image: prior?.image ?? null, active: true, sortOrder: 0,
            revision: (prior?.revision || 0) + 1,
            createdAt: prior?.createdAt ?? now, updatedAt: now };
          if (!before) defaultInventory = { schemaVersion: 1, productId: id,
            variantId, onHand: 0, reserved: 0, available: 0,
            lowStockThreshold: 5, revision: 1, updatedAt: now };
          for (const [kind, value] of [['variantId', variantId], ['variantSku', next.sku]]) {
            const reservation = await reserve(tx, db, kind, value, defaultVariantRef.path, now);
            if (reservation) planned.push(reservation);
          }
        }
        if (!before && !defaultVariant) throw new CatalogError('failed-precondition');
        patch.productType = 'SIMPLE';
        delete patch.simpleVariant;
      }
      if (patch.approvedMediaRef) {
        const source = await tx.get(db.doc(`products/${patch.approvedMediaRef.sourceProductId}`));
        if (!source.exists) throw new CatalogError('failed-precondition');
        patch.media = mediaFromProduct(source.data());
        delete patch.approvedMediaRef;
      }
      if (patch.approvedMediaAssetIds) {
        try {
          const images = [];
          for (const [index, assetId] of patch.approvedMediaAssetIds.entries()) {
            images.push(await resolveApproved(tx, db, bucket, assetId, undefined, index + 1));
          }
          patch.media = { thumbnail: images[0], images };
          delete patch.approvedMediaAssetIds;
        } catch { throw new CatalogError('failed-precondition'); }
      }
      let legacyId = before?.legacyId;
      if (!before) {
        counter = await tx.get(db.doc(COUNTER));
        legacyId = counter.data()?.next;
        if (!Number.isSafeInteger(legacyId) || legacyId < 1 || legacyId > 2147483647) {
          throw new CatalogError('failed-precondition');
        }
      }
      after = productAfter(before, patch, id, legacyId, now);
      if (type === 'SIMPLE') {
        after.defaultVariantId = defaultVariantRef.id;
        after.simpleSku = defaultVariant?.sku ?? before.simpleSku;
        after.simplePriceMinor = defaultVariant?.priceMinor ?? before.simplePriceMinor;
        after.simpleMrpMinor = defaultVariant?.mrpMinor ?? before.simpleMrpMinor;
        simpleState = await variantState(tx, db, id, defaultVariant && {
          id: defaultVariantRef.id, ...defaultVariant,
          ...(defaultInventory ? { newInventory: defaultInventory } : {}),
        });
        if (simpleState.variants.length !== 1 || simpleState.activeCount !== 1) {
          throw new CatalogError('failed-precondition');
        }
        after = { ...after, ...simpleState.derived };
      }
      await references(tx, db, after, after.status === 'ACTIVE');
      if (after.status === 'ACTIVE') {
        const state = simpleState ?? await variantState(tx, db, id);
        if (type === 'SIMPLE' && (state.variants.length !== 1
            || state.variants[0].id !== after.defaultVariantId)) {
          throw new CatalogError('failed-precondition');
        }
        after = { ...after, ...state.derived };
        publishable(after, state.activeCount);
      }
      for (const [kind, value] of [['productSlug', after.slug], ['legacyId', String(legacyId)]]) {
        const reservation = await reserve(tx, db, kind, value, ref.path, now);
        if (reservation) planned.push(reservation);
      }
    } else {
      if (action === 'PUBLISH' && before.status === 'ACTIVE') throw new CatalogError('failed-precondition');
      if (action === 'ARCHIVE' && before.status === 'ARCHIVED') throw new CatalogError('failed-precondition');
      if (action === 'PUBLISH' && before.status === 'ARCHIVED') throw new CatalogError('failed-precondition');
      after = { ...before, revision: before.revision + 1, updatedAt: now };
      if (action === 'PUBLISH') {
        await references(tx, db, after, true);
        const state = await variantState(tx, db, id);
        if (after.productType === 'SIMPLE' && (state.variants.length !== 1
            || state.variants[0].id !== after.defaultVariantId)) {
          throw new CatalogError('failed-precondition');
        }
        after = { ...after, ...state.derived, status: 'ACTIVE', publishedAt: now };
        publishable(after, state.activeCount);
      } else {
        await archiveDependencies(tx, db, id);
        after.status = 'ARCHIVED';
      }
    }
    const response = { product: detail(id, after) };
    const globalReviewFence = await reviewFence.readGlobal(tx, db, id);
    for (const reservation of planned) tx.create(reservation.ref, reservation.data);
    if (counter) tx.update(db.doc(COUNTER), { next: after.legacyId + 1, updatedAt: now });
    if (defaultInventory) tx.create(defaultInventoryRef, defaultInventory);
    if (defaultVariant) tx.set(defaultVariantRef, defaultVariant);
    tx.set(ref, after);
    reviewFence.bumpGlobal(tx, globalReviewFence);
    recordMutation(tx, db, session, 'product', action, input, opened.requestHash,
      id, before, after, response);
    return response;
  });
}

module.exports = { MAX_VARIANTS, COUNTER, productIdFor, summary, detail,
  defaultVariantIdFor, listProducts, getProduct, references, variantState, mutateProduct };
