'use strict';

const { FieldPath, FieldValue } = require('firebase-admin/firestore');
const { CatalogError, identifier, normalizedName, slug } = require('./catalog-validation');
const { categoryKeys, brandKeys, keyPath, reserve } = require('./catalog-keys');
const { MIGRATION } = require('./catalog-repository');
const { COUNTER } = require('./product-repository');

const PAGE_SIZE = 50;

async function scan(query, visit) {
  let cursor;
  for (;;) {
    let page = query.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) page = page.startAfter(cursor);
    const snapshot = await page.get();
    for (const doc of snapshot.docs) await visit(doc);
    if (snapshot.size < PAGE_SIZE) return;
    cursor = snapshot.docs.at(-1);
  }
}

function keysFor(kind, data, id) {
  if (kind === 'category') {
    if (data.parentId !== null && data.parentId !== undefined) identifier(data.parentId);
    if (!Array.isArray(data.path) || data.path.length < 1 || data.path.length > 3
        || data.path.at(-1) !== id
        || (data.parentId == null ? data.path.length !== 1
          : data.path.at(-2) !== data.parentId)
        || data.path.some((segment) => { try { identifier(segment); return false; } catch { return true; } })
        || !Number.isSafeInteger(data.level) || data.level !== data.path.length - 1
        || typeof data.active !== 'boolean' || !Number.isSafeInteger(data.sortOrder)) {
      throw new CatalogError('invalid-argument');
    }
    return categoryKeys(slug(data.slug), normalizedName(data.name), data.parentId || null);
  }
  if (kind === 'brand') {
    if (typeof data.active !== 'boolean' || !Number.isSafeInteger(data.sortOrder)) {
      throw new CatalogError('invalid-argument');
    }
    return brandKeys(slug(data.slug), normalizedName(data.name));
  }
  if (kind === 'product') {
    if (!Number.isSafeInteger(data.legacyId) || data.legacyId < 1
        || data.legacyId > 2147483647
        || !['ACTIVE', 'DRAFT', 'ARCHIVED'].includes(data.status)
        || data.normalizedName !== normalizedName(data.name)) {
      throw new CatalogError('invalid-argument');
    }
    return [['legacyId', String(data.legacyId)], ['productSlug', slug(data.slug)]];
  }
  if (typeof data.sku !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(data.sku)
      || typeof data.active !== 'boolean') {
    throw new CatalogError('invalid-argument');
  }
  return [['variantId', identifier(id)], ['variantSku', data.sku.toUpperCase()]];
}

async function inventory(db) {
  const report = { counts: { categories: 0, brands: 0, products: 0, variants: 0 },
    missingRevisions: [], issues: [], reservationConflicts: [], plannedReservations: 0,
    maxLegacyId: 0 };
  const records = [];
  const seen = new Map();
  const categories = new Map();
  const brands = new Map();
  const products = [];
  const variants = [];
  const processDoc = async (kind, doc) => {
    report.counts[kind === 'category' ? 'categories' : `${kind}s`]++;
    const data = doc.data();
    if (kind === 'category') categories.set(doc.id, data);
    if (kind === 'brand') brands.set(doc.id, data);
    if (kind === 'product') products.push({ path: doc.ref.path, data });
    if (kind === 'variant') variants.push({ path: doc.ref.path, id: doc.id, data });
    try {
      identifier(doc.id);
      if (data.revision === undefined) report.missingRevisions.push(doc.ref.path);
      else if (!Number.isSafeInteger(data.revision) || data.revision < 1) throw new CatalogError('invalid-argument');
      const keys = keysFor(kind, data, doc.id);
      if (kind === 'product') report.maxLegacyId = Math.max(report.maxLegacyId, data.legacyId);
      for (const [keyKind, value] of keys) {
        const path = keyPath(keyKind, value);
        const other = seen.get(path);
        if (other && other !== doc.ref.path) report.issues.push(`Duplicate ${keyKind}: ${other}, ${doc.ref.path}`);
        seen.set(path, doc.ref.path);
        report.plannedReservations++;
      }
      records.push({ kind, path: doc.ref.path, keys });
    } catch {
      report.issues.push(`Missing or invalid required catalog field: ${doc.ref.path}`);
    }
  };
  await scan(db.collection('categories'), (doc) => processDoc('category', doc));
  await scan(db.collection('brands'), (doc) => processDoc('brand', doc));
  await scan(db.collection('products'), async (product) => {
    await processDoc('product', product);
    await scan(product.ref.collection('variants'), (doc) => processDoc('variant', doc));
  });
  for (const product of products) {
    const data = product.data;
    if (data.categoryId && !categories.has(data.categoryId)) {
      report.issues.push(`Missing category reference: ${product.path}`);
    }
    if (data.brandId && !brands.has(data.brandId)) {
      report.issues.push(`Missing brand reference: ${product.path}`);
    }
    if (data.status === 'ACTIVE' && (!categories.get(data.categoryId)?.active
        || !brands.get(data.brandId)?.active)) {
      report.issues.push(`Inactive publishing reference: ${product.path}`);
    }
    if (data.status === 'ACTIVE' && !variants.some((variant) =>
      variant.path.startsWith(`${product.path}/variants/`) && variant.data.active)) {
      report.issues.push(`Active product without active variant: ${product.path}`);
    }
  }
  for (const [id, category] of categories) {
    if (category.parentId && !categories.has(category.parentId)) {
      report.issues.push(`Missing parent category: categories/${id}`);
    }
  }
  for (let i = 0; i < variants.length; i += PAGE_SIZE) {
    const slice = variants.slice(i, i + PAGE_SIZE);
    const snapshots = await db.getAll(...slice.map((item) => db.doc(`inventory/${item.id}`)));
    for (let j = 0; j < slice.length; j++) {
      const item = slice[j];
      const parentId = item.path.split('/')[1];
      const stock = snapshots[j].data();
      if (item.data.productId !== parentId || !stock
          || stock.productId !== parentId || stock.variantId !== item.id
          || !Number.isSafeInteger(stock.available) || stock.available < 0
          || !Number.isSafeInteger(stock.onHand) || stock.onHand < 0
          || !Number.isSafeInteger(stock.reserved) || stock.reserved < 0
          || stock.onHand - stock.reserved !== stock.available) {
        report.issues.push(`Invalid variant inventory or parent: ${item.path}`);
      }
    }
  }
  const counter = await db.doc(COUNTER).get();
  if (report.maxLegacyId >= 2147483647) {
    report.issues.push('No Android-compatible legacy ID remains available.');
  }
  if (counter.exists && (!Number.isSafeInteger(counter.data().next)
      || counter.data().next <= report.maxLegacyId || counter.data().next > 2147483647)) {
    report.issues.push(`Invalid legacy ID counter: ${COUNTER}`);
  }
  for (let i = 0; i < records.length; i += PAGE_SIZE) {
    const slice = records.slice(i, i + PAGE_SIZE);
    const refs = slice.flatMap((record) => record.keys.map(([kind, value]) => db.doc(keyPath(kind, value))));
    for (let j = 0; j < refs.length; j += PAGE_SIZE) {
      const batchRefs = refs.slice(j, j + PAGE_SIZE);
      const snapshots = await db.getAll(...batchRefs);
      for (let k = 0; k < snapshots.length; k++) {
        const snapshot = snapshots[k];
        if (!snapshot.exists) continue;
        const record = slice[Math.floor((j + k) / 2)];
        const current = snapshot.data();
        if (current.targetPath !== record?.path) {
          report.reservationConflicts.push(snapshot.ref.path);
        }
      }
    }
  }
  return { report, records };
}

async function backfill(db, records, report) {
  if (report.issues.length || report.reservationConflicts.length) {
    throw new CatalogError('failed-precondition');
  }
  const marker = db.doc(MIGRATION);
  await db.runTransaction(async (tx) => {
    const current = await tx.get(marker);
    if (current.exists && (current.data().schemaVersion !== 1
        || !['MIGRATING', 'READY'].includes(current.data().state))) {
      throw new CatalogError('failed-precondition');
    }
    tx.set(marker, { schemaVersion: 1, state: 'MIGRATING',
      updatedAt: FieldValue.serverTimestamp() });
  });
  for (const record of records) {
    await db.runTransaction(async (tx) => {
      const ref = db.doc(record.path);
      const current = await tx.get(ref);
      if (!current.exists) throw new CatalogError('failed-precondition');
      const keys = keysFor(record.kind, current.data(), ref.id);
      if (JSON.stringify(keys) !== JSON.stringify(record.keys)) {
        throw new CatalogError('failed-precondition');
      }
      const planned = [];
      for (const [kind, value] of keys) {
        const reservation = await reserve(tx, db, kind, value, ref.path, FieldValue.serverTimestamp());
        if (reservation) planned.push(reservation);
      }
      for (const reservation of planned) tx.create(reservation.ref, reservation.data);
      if (current.data().revision === undefined) tx.update(ref, { revision: 1 });
    });
  }
  await db.runTransaction(async (tx) => {
    const counterRef = db.doc(COUNTER);
    const counter = await tx.get(counterRef);
    if (counter.exists && (!Number.isSafeInteger(counter.data().next)
        || counter.data().next <= report.maxLegacyId)) throw new CatalogError('failed-precondition');
    if (!counter.exists) tx.create(counterRef, { schemaVersion: 1,
      next: report.maxLegacyId + 1, updatedAt: FieldValue.serverTimestamp() });
  });
  const checked = await inventory(db);
  if (checked.report.issues.length || checked.report.reservationConflicts.length
      || checked.report.missingRevisions.length) throw new CatalogError('failed-precondition');
  await db.runTransaction(async (tx) => {
    const current = await tx.get(marker);
    if (!current.exists || current.data().state !== 'MIGRATING'
        || current.data().schemaVersion !== 1) throw new CatalogError('failed-precondition');
    tx.set(marker, { schemaVersion: 1, state: 'READY',
      updatedAt: FieldValue.serverTimestamp() });
  });
}

module.exports = { PAGE_SIZE, keysFor, inventory, backfill };
