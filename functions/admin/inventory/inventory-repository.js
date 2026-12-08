'use strict';

const { createHash } = require('node:crypto');
const { FieldPath, Timestamp } = require('firebase-admin/firestore');
const { validGrant } = require('../../admin-authorization');
const { InventoryError } = require('./inventory-validation');
const { quantities, adjust, stockState } = require('./inventory-model');

const MAX_SCAN = 100;
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function hash(input) {
  return createHash('sha256').update(canonical(input)).digest('hex');
}
function date(value) {
  return value instanceof Timestamp ? value.toDate().toISOString() : null;
}
function binding(kind, input, session) {
  return hash({ kind, uid: session.uid, grantVersion: session.grantVersion,
    productId: input.productId ?? null, skuPrefix: input.skuPrefix ?? null,
    productPrefix: input.productPrefix ?? null, active: input.active ?? null,
    stockState: input.stockState ?? null, variantId: input.variantId ?? null });
}
function encode(kind, input, session, id, position) {
  return Buffer.from(JSON.stringify({ v: 1, b: binding(kind, input, session),
    id, position })).toString('base64url');
}
function decode(kind, input, session) {
  if (!input.cursor) return null;
  try {
    const bytes = Buffer.from(input.cursor, 'base64url');
    if (bytes.length > 1500 || bytes.toString('base64url') !== input.cursor) throw Error();
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (Object.keys(parsed).sort().join(',') !== 'b,id,position,v'
        || parsed.v !== 1 || parsed.b !== binding(kind, input, session)
        || typeof parsed.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(parsed.id)
        || typeof parsed.position !== 'string' || parsed.position.length > 80) throw Error();
    return parsed;
  } catch { throw new InventoryError('invalid-argument'); }
}
function summary(variantId, data, variant, product) {
  const stock = quantities(data, variantId);
  if (!variant || variant.productId !== stock.productId || !product) {
    throw new InventoryError('failed-precondition');
  }
  if (typeof product.name !== 'string' || !product.name || product.name.length > 120
      || !['DRAFT', 'ACTIVE', 'ARCHIVED'].includes(product.status)
      || typeof variant.sku !== 'string' || !variant.sku || variant.sku.length > 80
      || typeof variant.name !== 'string' || !variant.name || variant.name.length > 120
      || typeof variant.active !== 'boolean') throw new InventoryError('failed-precondition');
  return { productId: stock.productId, variantId,
    productName: product.name,
    productStatus: product.status,
    sku: variant.sku, variantName: variant.name,
    active: variant.active === true,
    onHand: stock.onHand, reserved: stock.reserved, available: stock.available,
    lowStockThreshold: stock.lowStockThreshold, stockState: stockState(stock),
    revision: stock.revision, updatedAt: date(stock.updatedAt) };
}
async function records(db, docs) {
  const productIds = [...new Set(docs.map((doc) => doc.get('productId')))];
  if (productIds.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id))) {
    throw new InventoryError('failed-precondition');
  }
  const variantRefs = docs.map((doc) => db.doc(`products/${doc.get('productId')}`)
    .collection('variants').doc(doc.id));
  const productRefs = productIds.map((id) => db.doc(`products/${id}`));
  const snaps = docs.length ? await db.getAll(...variantRefs, ...productRefs) : [];
  const productMap = new Map(productIds.map((id, index) =>
    [id, snaps[docs.length + index].data()]));
  return docs.map((doc, index) => summary(doc.id, doc.data(),
    snaps[index].data(), productMap.get(doc.get('productId'))));
}
async function list(db, input, session) {
  let query = db.collection('inventory');
  if (input.productId) query = query.where('productId', '==', input.productId);
  if (input.stockState === 'OUT_OF_STOCK') query = query.where('available', '==', 0);
  else if (input.stockState === 'LOW_STOCK') query = query.where('available', '>=', 1)
    .where('available', '<=', 100);
  else if (input.stockState === 'IN_STOCK') query = query.where('available', '>', 0);
  const stockOrdered = Boolean(input.stockState);
  if (stockOrdered) query = query.orderBy('available').orderBy(FieldPath.documentId());
  else query = query.orderBy(FieldPath.documentId());
  const cursor = decode('inventory', input, session);
  if (cursor) {
    const position = await db.doc(`inventory/${cursor.id}`).get();
    if (!position.exists || (stockOrdered && String(position.get('available')) !== cursor.position)
        || (input.productId && position.get('productId') !== input.productId)) {
      throw new InventoryError('invalid-argument');
    }
    query = stockOrdered ? query.startAfter(Number(cursor.position), cursor.id)
      : query.startAfter(cursor.id);
  }
  const window = Math.min(MAX_SCAN, input.limit * 4);
  const snapshot = await query.limit(window + 1).get();
  const scanned = snapshot.docs.slice(0, window);
  const hydrated = await records(db, scanned);
  const matched = hydrated.map((item, index) => ({ item, index })).filter(({ item }) =>
    (input.active === undefined || item.active === input.active)
    && (!input.stockState || item.stockState === input.stockState)
    && (!input.skuPrefix || item.sku.startsWith(input.skuPrefix))
    && (!input.productPrefix || item.productName.toLowerCase().startsWith(input.productPrefix)));
  const result = { items: matched.slice(0, input.limit).map(({ item }) => item) };
  // A page scans at most 100 candidates. The cursor advances over scanned records;
  // clients may receive a short page when post-query filters are selective.
  if ((snapshot.size > window || matched.length > input.limit) && scanned.length) {
    const last = matched.length > input.limit
      ? scanned[matched[input.limit - 1].index] : scanned.at(-1);
    result.nextCursor = encode('inventory', input, session, last.id,
      stockOrdered ? String(last.get('available')) : last.id);
  }
  return result;
}
async function get(db, input) {
  const snap = await db.doc(`inventory/${input.variantId}`).get();
  if (!snap.exists) throw new InventoryError('not-found');
  return { inventory: (await records(db, [snap]))[0] };
}
function movementSummary(id, data) {
  if (!data || !['RECEIPT', 'REMOVAL', 'CORRECTION', 'CHECKOUT'].includes(data.kind)
      || !Number.isSafeInteger(data.deltaOnHand) || !Number.isSafeInteger(data.beforeOnHand)
      || !Number.isSafeInteger(data.afterOnHand)
      || !Number.isSafeInteger(data.beforeAvailable)
      || !Number.isSafeInteger(data.afterAvailable)
      || !Number.isSafeInteger(data.beforeRevision)
      || !Number.isSafeInteger(data.afterRevision)
      || data.beforeOnHand < 0 || data.afterOnHand < 0
      || data.beforeAvailable < 0 || data.afterAvailable < 0
      || data.beforeRevision < 0 || data.afterRevision !== data.beforeRevision + 1
      || data.deltaOnHand !== data.afterOnHand - data.beforeOnHand
      || data.deltaOnHand !== data.afterAvailable - data.beforeAvailable
      || typeof data.productId !== 'string' || typeof data.variantId !== 'string'
      || !/^[A-Za-z0-9_-]{1,128}$/.test(data.productId)
      || !/^[A-Za-z0-9_-]{1,128}$/.test(data.variantId)
      || typeof data.reasonCode !== 'string' || data.reasonCode.length > 40
      || (data.note !== undefined && (typeof data.note !== 'string'
        || data.note.length > 200))
      || (data.actorUid !== null && data.actorUid !== undefined
        && (typeof data.actorUid !== 'string' || data.actorUid.length > 128))
      || (data.checkoutOrderId !== null && data.checkoutOrderId !== undefined
        && (typeof data.checkoutOrderId !== 'string'
          || data.checkoutOrderId.length > 128))
      || !(data.createdAt instanceof Timestamp)) throw new InventoryError('failed-precondition');
  return { id, productId: data.productId, variantId: data.variantId,
    kind: data.kind, deltaOnHand: data.deltaOnHand,
    beforeOnHand: data.beforeOnHand, afterOnHand: data.afterOnHand,
    beforeAvailable: data.beforeAvailable, afterAvailable: data.afterAvailable,
    beforeRevision: data.beforeRevision, afterRevision: data.afterRevision,
    reasonCode: data.reasonCode, note: data.note ?? '',
    actorUid: data.actorUid ?? null, checkoutOrderId: data.checkoutOrderId ?? null,
    createdAt: date(data.createdAt) };
}
async function movements(db, input, session) {
  let query = db.collection('stockMovements').where('variantId', '==', input.variantId)
    .orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
  const cursor = decode('movement', input, session);
  if (cursor) {
    const snap = await db.doc(`stockMovements/${cursor.id}`).get();
    const stamp = snap.get('createdAt');
    if (!snap.exists || snap.get('variantId') !== input.variantId
        || !(stamp instanceof Timestamp)
        || `${stamp.seconds}:${stamp.nanoseconds}` !== cursor.position) {
      throw new InventoryError('invalid-argument');
    }
    query = query.startAfter(stamp, cursor.id);
  }
  const snap = await query.limit(input.limit + 1).get();
  const docs = snap.docs.slice(0, input.limit);
  const result = { items: docs.map((doc) => movementSummary(doc.id, doc.data())) };
  if (snap.size > input.limit && docs.length) {
    const last = docs.at(-1); const stamp = last.get('createdAt');
    result.nextCursor = encode('movement', input, session, last.id,
      `${stamp.seconds}:${stamp.nanoseconds}`);
  }
  return result;
}
async function grant(tx, db, session) {
  const snap = await tx.get(db.doc(`adminRoleGrants/${session.uid}`));
  if (!snap.exists || !validGrant(snap.data(), session.uid, 'inventory')
      || snap.data().version !== session.grantVersion) {
    throw new InventoryError('permission-denied');
  }
}
async function mutate(db, input, session) {
  const inventoryRef = db.doc(`inventory/${input.variantId}`);
  const auditRef = db.doc(`adminAuditLogs/${input.operationId}`);
  const resultRef = db.doc(`inventoryOperationResults/${input.operationId}`);
  const movementRef = db.doc(`stockMovements/${input.operationId}`);
  const requestHash = hash(input);
  return db.runTransaction(async (tx) => {
    await grant(tx, db, session);
    const audit = await tx.get(auditRef);
    if (audit.exists) {
      const prior = audit.data();
      if (prior.kind !== 'INVENTORY_ADJUSTMENT' || prior.actorUid !== session.uid
          || prior.grantVersion !== session.grantVersion
          || prior.requestHash !== requestHash) throw new InventoryError('already-exists');
      const replay = await tx.get(resultRef);
      if (!replay.exists || replay.get('requestHash') !== requestHash
          || replay.get('actorUid') !== session.uid || !replay.get('response')) {
        throw new InventoryError('failed-precondition');
      }
      return replay.get('response');
    }
    const snap = await tx.get(inventoryRef);
    if (!snap.exists) throw new InventoryError('not-found');
    const before = quantities(snap.data(), input.variantId);
    const productRef = db.doc(`products/${before.productId}`);
    const [product, variant] = await Promise.all([
      tx.get(productRef), tx.get(productRef.collection('variants').doc(input.variantId))]);
    if (!product.exists || !variant.exists || variant.get('productId') !== before.productId) {
      throw new InventoryError('failed-precondition');
    }
    // Inactive or archived catalog records may receive a SET correction only.
    // Inventory adjustment never activates a variant or publishes a product.
    if ((variant.get('active') !== true || product.get('status') === 'ARCHIVED')
        && input.mode !== 'SET') throw new InventoryError('failed-precondition');
    const after = adjust(before, input);
    const now = Timestamp.now();
    const response = { inventory: summary(input.variantId,
      { ...before, ...after, updatedAt: now }, variant.data(), product.data()) };
    tx.update(inventoryRef, { onHand: after.onHand, available: after.available,
      revision: after.revision, updatedAt: now });
    tx.create(movementRef, { schemaVersion: 1, productId: before.productId,
      variantId: input.variantId, kind: after.kind, deltaOnHand: after.deltaOnHand,
      beforeOnHand: before.onHand, afterOnHand: after.onHand,
      beforeAvailable: before.available, afterAvailable: after.available,
      beforeRevision: before.revision, afterRevision: after.revision,
      reasonCode: input.reasonCode, note: input.note, actorUid: session.uid,
      checkoutOrderId: null, createdAt: now });
    tx.create(auditRef, { schemaVersion: 1, kind: 'INVENTORY_ADJUSTMENT',
      actorUid: session.uid, grantVersion: session.grantVersion,
      operationId: input.operationId, requestHash,
      targetType: 'inventory', targetId: input.variantId,
      before: { onHand: before.onHand, available: before.available,
        revision: before.revision },
      after: { onHand: after.onHand, available: after.available,
        revision: after.revision }, createdAt: now });
    tx.create(resultRef, { schemaVersion: 1, actorUid: session.uid,
      grantVersion: session.grantVersion, requestHash, response, createdAt: now });
    return response;
  });
}
async function operationStatus(db, input, session) {
  const audit = await db.doc(`adminAuditLogs/${input.operationId}`).get();
  if (!audit.exists) return { state: 'UNCONFIRMED' };
  const data = audit.data();
  if (data.kind !== 'INVENTORY_ADJUSTMENT' || data.actorUid !== session.uid
      || data.grantVersion !== session.grantVersion) {
    throw new InventoryError('permission-denied');
  }
  const result = await db.doc(`inventoryOperationResults/${input.operationId}`).get();
  if (!result.exists || result.get('requestHash') !== data.requestHash
      || result.get('actorUid') !== session.uid) {
    throw new InventoryError('failed-precondition');
  }
  return { state: 'COMMITTED', response: result.get('response') };
}
module.exports = { MAX_SCAN, canonical, hash, summary, list, get, movements,
  mutate, operationStatus };
