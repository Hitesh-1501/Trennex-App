'use strict';

const { FieldPath, FieldValue } = require('firebase-admin/firestore');
const { ID } = require('./review-policy');
const fence = require('./review-fence');
const scoped = require('./review-reconciliation');

const PAGE = 25;
const PHASES = ['PRODUCTS', 'PRIVATE', 'PUBLIC', 'CONTRIBUTIONS', 'COMPLETE'];
const RUN = /^[A-Za-z0-9_-]{8,80}$/;
const checkpoint = (db) => db.doc('reviewGlobalReconciliation/current');
const safe = (n) => Number.isSafeInteger(n) && n >= 0;

function validate(state, runId) {
  if (!state || state.schemaVersion !== 1 || state.runId !== runId
      || state.state !== 'SCANNING' || !PHASES.includes(state.phase)
      || !safe(state.version) || state.version < 1 || !safe(state.scanned)
      || !safe(state.products) || !Array.isArray(state.fenceVector)
      || state.fenceVector.length !== fence.SHARDS
      || state.fenceVector.some((n) => !safe(n))
      || state.cursor !== null && typeof state.cursor !== 'string'
      || state.activeProductId !== null && !ID.test(state.activeProductId || ''))
    throw Error('GLOBAL_RECONCILIATION_CHECKPOINT_INVALID');
}

async function readVector(tx, db) {
  return fence.vector(await Promise.all(fence.globalRefs(db).map((ref) => tx.get(ref))));
}
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
async function advance(db, state, patch) {
  const ref = checkpoint(db);
  return db.runTransaction(async (tx) => {
    const [current, vector] = await Promise.all([
      tx.get(ref), readVector(tx, db)]);
    if (!current.exists || current.get('runId') !== state.runId
        || current.get('version') !== state.version || current.get('state') !== 'SCANNING')
      throw Error('GLOBAL_RECONCILIATION_STALE_CHECKPOINT');
    if (!same(vector, state.fenceVector)) throw Error('GLOBAL_RECONCILIATION_BOUNDARY_CHANGED');
    const next = { ...patch, version: state.version + 1 };
    tx.update(ref, next);
    return { ...state, ...next };
  });
}
async function start(db, runId) {
  if (!RUN.test(runId || '')) throw Error('GLOBAL_RECONCILIATION_RUN_INVALID');
  const ref = checkpoint(db);
  return db.runTransaction(async (tx) => {
    const [prior, vector] = await Promise.all([tx.get(ref), readVector(tx, db)]);
    if (prior.exists && prior.get('state') === 'SCANNING') {
      validate(prior.data(), runId);
      if (!same(prior.get('fenceVector'), vector))
        throw Error('GLOBAL_RECONCILIATION_BOUNDARY_CHANGED');
      return prior.data();
    }
    const state = { schemaVersion: 1, state: 'SCANNING', runId,
      version: prior.exists && safe(prior.get('version')) ? prior.get('version') + 1 : 1,
      phase: 'PRODUCTS', cursor: null, activeProductId: null,
      products: 0, scanned: 0, fenceVector: vector,
      startedAt: FieldValue.serverTimestamp() };
    tx.set(ref, state);
    return state;
  });
}
function pageQuery(db, phase, cursor) {
  const base = phase === 'PRIVATE' ? db.collection('trustedCustomerReviews')
    : phase === 'PUBLIC' ? db.collectionGroup('reviews')
      : db.collection('verifiedReviewContributions');
  let query = base.orderBy(FieldPath.documentId());
  if (cursor) query = query.startAfter(cursor);
  return query.limit(PAGE);
}
async function checkRow(db, phase, row) {
  let productId;
  if (phase === 'PUBLIC') {
    const parts = row.ref.path.split('/');
    if (parts.length !== 4 || parts[0] !== 'products' || parts[2] !== 'reviews')
      throw Error('GLOBAL_RECONCILIATION_PUBLIC_PATH_INVALID');
    productId = parts[1];
    if (row.get('schemaVersion') !== 1)
      throw Error('GLOBAL_RECONCILIATION_LEGACY_REVIEW_EVIDENCE');
  } else productId = row.get('productId');
  if (!ID.test(productId || '')) throw Error('GLOBAL_RECONCILIATION_PRODUCT_ID_INVALID');
  if (!(await db.doc(`products/${productId}`).get()).exists)
    throw Error('GLOBAL_RECONCILIATION_ORPHAN_PRODUCT');
  await scoped.inspectRow(db, productId, phase, row);
}
async function fail(db, state, reason) {
  const code = /^GLOBAL_RECONCILIATION_[A-Z_]+$/.test(reason || '')
    ? reason : 'GLOBAL_RECONCILIATION_OPERATION_UNAVAILABLE';
  await db.runTransaction(async (tx) => {
    const ref = checkpoint(db);
    const current = await tx.get(ref);
    if (!current.exists || current.get('runId') !== state.runId
        || current.get('version') !== state.version) return;
    tx.update(ref, { state: 'RECONCILIATION_REQUIRED', reason: code,
      version: state.version + 1, failedAt: FieldValue.serverTimestamp() });
  });
}
async function step(db, runId) {
  if (!RUN.test(runId || '')) throw Error('GLOBAL_RECONCILIATION_RUN_INVALID');
  const snap = await checkpoint(db).get();
  const state = snap.data();
  validate(state, runId);
  let working = state;
  try {
    if (state.phase === 'PRODUCTS') {
      let active = state.activeProductId;
      if (!active) {
        let query = db.collection('products').orderBy(FieldPath.documentId());
        if (state.cursor) query = query.startAfter(state.cursor);
        const rows = (await query.limit(1).get()).docs;
        if (!rows.length) return advance(db, state,
          { phase: 'PRIVATE', cursor: null, activeProductId: null });
        active = rows[0].id;
        if (!ID.test(active)) throw Error('GLOBAL_RECONCILIATION_PRODUCT_ID_INVALID');
        working = await advance(db, state, { activeProductId: active });
      }
      const inner = await db.doc(`reviewReconciliationCheckpoints/${active}`).get();
      if (!inner.exists || inner.get('runId') !== runId) {
        await scoped.start(db, active, runId);
      } else if (inner.get('state') === 'SCANNING') {
        await scoped.step(db, active, runId);
      } else if (inner.get('state') !== 'VERIFIED_AS_OF') {
        throw Error('GLOBAL_RECONCILIATION_PRODUCT_INCOMPLETE');
      }
      const latest = await db.doc(`reviewReconciliationCheckpoints/${active}`).get();
      if (latest.get('state') === 'VERIFIED_AS_OF') {
        const current = (await checkpoint(db).get()).data();
        validate(current, runId);
        return advance(db, current, { activeProductId: null, cursor: active,
          products: current.products + 1 });
      }
      return { state: 'SCANNING', productId: active };
    }
    if (state.phase === 'COMPLETE') {
      return advance(db, state, { state: 'VERIFIED_AS_OF',
        verifiedAt: FieldValue.serverTimestamp() });
    }
    const rows = (await pageQuery(db, state.phase, state.cursor).get()).docs;
    for (const row of rows) await checkRow(db, state.phase, row);
    if (rows.length) return advance(db, state, { cursor: state.phase === 'PUBLIC'
      ? rows.at(-1).ref.path : rows.at(-1).id, scanned: state.scanned + rows.length });
    return advance(db, state, { phase: PHASES[PHASES.indexOf(state.phase) + 1],
      cursor: null });
  } catch (error) {
    await fail(db, working, error.message);
    throw error;
  }
}

module.exports = { PAGE, PHASES, start, step, checkRow, pageQuery, validate };
