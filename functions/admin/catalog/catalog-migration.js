'use strict';

const { FieldPath, FieldValue } = require('firebase-admin/firestore');
const { CatalogError, identifier, normalizedName, slug } = require('./catalog-validation');
const { categoryKeys, brandKeys, keyPath, reserve } = require('./catalog-keys');
const { MIGRATION } = require('./catalog-repository');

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
        || !['ACTIVE', 'DRAFT', 'ARCHIVED'].includes(data.status)) {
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
    missingRevisions: [], issues: [], reservationConflicts: [], plannedReservations: 0 };
  const records = [];
  const seen = new Map();
  const processDoc = async (kind, doc) => {
    report.counts[kind === 'category' ? 'categories' : `${kind}s`]++;
    const data = doc.data();
    try {
      identifier(doc.id);
      if (data.revision === undefined) report.missingRevisions.push(doc.ref.path);
      else if (!Number.isSafeInteger(data.revision) || data.revision < 1) throw new CatalogError('invalid-argument');
      const keys = keysFor(kind, data, doc.id);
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
  await marker.set({ schemaVersion: 1, state: 'MIGRATING', updatedAt: FieldValue.serverTimestamp() });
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
  await marker.set({ schemaVersion: 1, state: 'READY', updatedAt: FieldValue.serverTimestamp() });
}

module.exports = { PAGE_SIZE, keysFor, inventory, backfill };
