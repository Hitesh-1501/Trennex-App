'use strict';

const { FieldPath, Timestamp, FieldValue } = require('firebase-admin/firestore');
const { LANES, GENERATION, VERSION, safe, add, laneFor,
  contribution, checkContribution, cancellationId, checkCancellation, zero } = require('./metric-policy');
const { readRegistration, writeRegistration } = require('./metric-registration');
const { validShard } = require('./metric-certification');
const { certificate } = require('./metric-dashboard');

const PAGE = 25;
const STATUSES = new Set(['CONFIRMED', 'PACKED', 'SHIPPED', 'IN_TRANSIT',
  'OUT_FOR_DELIVERY', 'DELIVERY_EXCEPTION', 'DELIVERED', 'CANCELLED']);

function validateHistorical(orderId, data, itemDocs) {
  if (!data || ![1, 2].includes(data.schemaVersion)) throw new Error('UNSUPPORTED_SCHEMA');
  if (!(data.placedAt instanceof Timestamp)) throw new Error('MISSING_PLACEMENT_TIMESTAMP');
  if (!STATUSES.has(data.status)) throw new Error('UNKNOWN_LIFECYCLE_STATUS');
  if (data.currency !== 'INR') throw new Error('INVALID_CURRENCY');
  if (data.payment?.method !== 'COD') throw new Error('INVALID_PAYMENT_METHOD');
  if (!safe(data.totalMinor) || !safe(data.subtotalMinor) || !safe(data.shippingMinor)
      || !safe(data.taxMinor) || !safe(data.discountMinor)) throw new Error('INVALID_MONETARY_ARITHMETIC');
  if (typeof data.userId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(data.userId)
      || typeof data.orderNumber !== 'string'
      || !/^TNX-[A-Z0-9-]{1,96}$/.test(data.orderNumber)) throw new Error('INVALID_ORDER_IDENTITY');
  if (itemDocs.length > 50) throw new Error('EXCESS_ITEM_DOCUMENTS');
  if (itemDocs.length < 1) throw new Error('INVALID_PURCHASED_ITEMS');
  let quantity = 0; let effective = 0; let discount = 0;
  let baseSubtotal = 0; let promotion = 0; let coupon = 0;
  for (const doc of itemDocs) {
    const item = doc.data();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(doc.id)
        || !/^[A-Za-z0-9_-]{1,128}$/.test(item.productId ?? '')
        || !/^[A-Za-z0-9_-]{1,128}$/.test(item.variantId ?? '')
        || !safe(item.quantity) || item.quantity < 1 || item.quantity > 10
        || !safe(item.unitPriceMinor) || !safe(item.unitMrpMinor)
        || !safe(item.lineTotalMinor) || !safe(item.discountMinor))
      throw new Error('INVALID_PURCHASED_ITEMS');
    const base = item.unitPriceMinor * item.quantity;
    const saving = Math.max(0, item.unitMrpMinor - item.unitPriceMinor) * item.quantity;
    if (!safe(base) || !safe(saving) || item.discountMinor !== saving)
      throw new Error('INVALID_MONETARY_ARITHMETIC');
    if (data.schemaVersion === 1 && item.lineTotalMinor !== base)
      throw new Error('INVALID_MONETARY_ARITHMETIC');
    if (data.schemaVersion === 2 && (item.pricingVersion !== 2
        || !safe(item.baseSellingLineTotalMinor)
        || !safe(item.promotionDiscountMinor) || !safe(item.couponDiscountMinor)
        || item.baseSellingLineTotalMinor !== base
        || item.lineTotalMinor !== base - item.promotionDiscountMinor - item.couponDiscountMinor
        || item.promotionDiscountMinor + item.couponDiscountMinor > base))
      throw new Error('INVALID_MONETARY_ARITHMETIC');
    quantity = add(quantity, item.quantity);
    effective = add(effective, item.lineTotalMinor);
    discount = add(discount, saving);
    baseSubtotal = add(baseSubtotal, base);
    if (data.schemaVersion === 2) {
      promotion = add(promotion, item.promotionDiscountMinor);
      coupon = add(coupon, item.couponDiscountMinor);
    }
  }
  if (data.itemCount !== quantity || data.discountMinor !== discount)
    throw new Error('INVALID_MONETARY_ARITHMETIC');
  if (data.schemaVersion === 1 && (data.subtotalMinor !== effective
      || !safe(data.subtotalMinor + data.shippingMinor + data.taxMinor)
      || data.totalMinor !== data.subtotalMinor + data.shippingMinor + data.taxMinor))
    throw new Error('INVALID_MONETARY_ARITHMETIC');
  if (data.schemaVersion === 2 && (data.pricingVersion !== 2
      || !safe(data.baseSellingSubtotalMinor) || !safe(data.catalogMrpSavingsMinor)
      || !safe(data.promotionDiscountMinor) || !safe(data.couponDiscountMinor)
      || !safe(data.effectiveSubtotalMinor)
      || data.baseSellingSubtotalMinor !== data.subtotalMinor
      || data.baseSellingSubtotalMinor !== baseSubtotal
      || data.promotionDiscountMinor !== promotion
      || data.couponDiscountMinor !== coupon
      || data.catalogMrpSavingsMinor !== discount
      || data.effectiveSubtotalMinor !== effective
      || !safe(effective + data.shippingMinor + data.taxMinor)
      || data.totalMinor !== effective + data.shippingMinor + data.taxMinor
      || data.subtotalMinor - data.promotionDiscountMinor - data.couponDiscountMinor !== effective))
    throw new Error('INVALID_MONETARY_ARITHMETIC');
  return { orderId, placedAt: data.placedAt, totalMinor: data.totalMinor,
    currency: 'INR', sourceSchemaVersion: data.schemaVersion,
    cancelled: data.status === 'CANCELLED' };
}

async function initializeEmptyLedgers(db, generation = GENERATION) {
  for (let lane = 0; lane < LANES; lane += 1) {
    const issuedRef = db.doc(`orderMetricIssued/${lane}`);
    const appliedRef = db.doc(`orderMetricApplied/${generation}_${lane}`);
    const [issued, applied] = await Promise.all([issuedRef.get(), appliedRef.get()]);
    if (!issued.exists) {
      const existing = await db.collection('orderMetricContributions')
        .where('lane', '==', lane).limit(1).get();
      if (!existing.empty) throw new Error('MISSING_ISSUED_LEDGER');
      await issuedRef.create({ schemaVersion: VERSION, lane, issued: 0 });
    } else if (issued.get('schemaVersion') !== VERSION || issued.get('lane') !== lane
        || !safe(issued.get('issued'))) throw new Error('INVALID_ISSUED_LEDGER');
    if (!applied.exists) {
      const existing = await db.collection('orderMetricReceipts')
        .where('generation', '==', generation).where('lane', '==', lane).limit(1).get();
      if (!existing.empty) throw new Error('MISSING_APPLIED_LEDGER');
      await appliedRef.create({ schemaVersion: VERSION, generation, lane,
        applied: 0, watermark: 0, ...zero(), days: {} });
    }
  }
  const ref = db.doc(`orderMetricGenerations/${generation}`);
  if (!(await ref.get()).exists) await ref.create({ schemaVersion: VERSION,
    state: 'INITIALIZING', historyComplete: false, lastOrderId: null,
    invalidCount: 0, currentCertificate: null });
  const controlRef = db.doc('orderMetricControl/current');
  if (!(await controlRef.get()).exists && generation === GENERATION)
    await controlRef.create({ schemaVersion: VERSION, active: GENERATION,
      building: null });
}

async function beginRebuild(db, candidate) {
  if (!/^g[2-9][0-9]{0,5}$/.test(candidate)) throw new Error('INVALID_GENERATION');
  const controlRef = db.doc('orderMetricControl/current');
  await db.runTransaction(async (tx) => {
    const control = await tx.get(controlRef);
    if (!control.exists || control.get('schemaVersion') !== VERSION
        || control.get('building') !== null || control.get('active') === candidate)
      throw new Error('REBUILD_UNAVAILABLE');
    const generation = await tx.get(db.doc(`orderMetricGenerations/${candidate}`));
    if (generation.exists) throw new Error('GENERATION_EXISTS');
    tx.update(controlRef, { building: candidate });
  });
  await initializeEmptyLedgers(db, candidate);
  return { state: 'INITIALIZING', candidate };
}

async function activateRebuild(db, candidate) {
  const controlRef = db.doc('orderMetricControl/current');
  return db.runTransaction(async (tx) => {
    const control = await tx.get(controlRef);
    const gen = await tx.get(db.doc(`orderMetricGenerations/${candidate}`));
    if (!control.exists || control.get('building') !== candidate
        || !gen.exists || gen.get('state') !== 'ACTIVE'
        || gen.get('historyComplete') !== true
        || gen.get('reconciliationVerified') !== true
        || typeof gen.get('currentCertificate') !== 'string')
      throw new Error('CANDIDATE_NOT_CERTIFIED');
    const cert = await tx.get(db.doc(`orderMetricCertificates/${gen.get('currentCertificate')}`));
    if (!cert.exists || cert.get('generation') !== candidate
        || !Array.isArray(cert.get('positions'))
        || cert.get('positions').length !== LANES) throw new Error('CANDIDATE_NOT_CERTIFIED');
    const verified = certificate(cert.data(), candidate);
    const issuedRefs = Array.from({ length: LANES }, (_, lane) => db.doc(`orderMetricIssued/${lane}`));
    const appliedRefs = Array.from({ length: LANES }, (_, lane) => db.doc(`orderMetricApplied/${candidate}_${lane}`));
    const [issued, applied] = await Promise.all([tx.getAll(...issuedRefs), tx.getAll(...appliedRefs)]);
    for (let lane = 0; lane < LANES; lane += 1) {
      const position = cert.get('positions')[lane];
      if (!issued[lane].exists || !applied[lane].exists
          || issued[lane].get('issued') !== position
          || applied[lane].get('applied') !== position
          || applied[lane].get('watermark') !== position)
        throw new Error('CANDIDATE_HAS_PENDING_CONTRIBUTIONS');
    }
    const refs = [];
    for (let lane = 0; lane < LANES; lane += 1) {
      refs.push(db.doc(`orderMetricTotals/${candidate}/shards/${lane}`));
      for (const row of verified.daily)
        refs.push(db.doc(`orderMetricDays/${candidate}_${row.day}/shards/${lane}`));
    }
    const shards = await tx.getAll(...refs);
    const totals = zero();
    const days = Object.fromEntries(verified.daily.map((row) => [row.day, zero()]));
    let index = 0;
    for (let lane = 0; lane < LANES; lane += 1) {
      const laneTotals = validShard(shards[index++], candidate, lane, null,
        applied[lane].data());
      for (const key of Object.keys(totals)) totals[key] = add(totals[key], laneTotals[key]);
      for (const row of verified.daily) {
        const bucket = validShard(shards[index++], candidate, lane, row.day,
          applied[lane].get('days')?.[row.day] || zero());
        for (const key of Object.keys(totals))
          days[row.day][key] = add(days[row.day][key], bucket[key]);
      }
    }
    if (Object.keys(totals).some((key) => totals[key] !== verified.totals[key])
        || verified.daily.some((row) => Object.keys(totals)
          .some((key) => days[row.day][key] !== row[key])))
      throw new Error('CANDIDATE_COUNTER_DRIFT');
    tx.update(controlRef, { active: candidate, building: null,
      activatedAt: FieldValue.serverTimestamp() });
    return { state: 'ACTIVE', generation: candidate };
  });
}

async function scanPage(db, generation = GENERATION) {
  const genRef = db.doc(`orderMetricGenerations/${generation}`);
  const genSnap = await genRef.get();
  if (!genSnap.exists || genSnap.get('state') !== 'INITIALIZING'
      || genSnap.get('historyComplete') !== false) throw new Error('GENERATION_NOT_INITIALIZING');
  let query = db.collection('orders').orderBy(FieldPath.documentId()).limit(PAGE);
  if (genSnap.get('lastOrderId')) query = query.startAfter(genSnap.get('lastOrderId'));
  const page = await query.get();
  let invalid = 0; let registered = 0;
  for (const order of page.docs) {
    try {
      const items = await order.ref.collection('items')
        .orderBy(FieldPath.documentId()).limit(51).get();
      const fields = validateHistorical(order.id, order.data(), items.docs);
      const result = await db.runTransaction(async (tx) => {
        const current = await tx.get(order.ref);
        if (!current.exists || current.updateTime.toMillis() !== order.updateTime.toMillis())
          throw new Error('HISTORICAL_ORDER_CHANGED');
        const existing = await tx.get(db.doc(`orderMetricContributions/${order.id}`));
        const delta = await tx.get(db.doc(`orderMetricContributions/${cancellationId(order.id)}`));
        if (existing.exists) {
          const item = checkContribution(existing.data(), order.id);
          const expected = contribution({ ...fields, cancelled: item.cancelled,
            lane: item.lane,
            sequence: item.sequence });
          if (item.digest !== expected.digest) throw new Error('CONFLICTING_CONTRIBUTION');
          if (fields.cancelled) {
            if (item.cancelled && delta.exists) throw new Error('DUPLICATE_CANCELLATION');
            if (!item.cancelled && !delta.exists) throw new Error('MISSING_CANCELLATION');
          } else if (item.cancelled || delta.exists) throw new Error('CONFLICTING_CANCELLATION');
          if (delta.exists) {
            const cancellation = checkCancellation(delta.data(), delta.id);
            if (cancellation.placementDigest !== item.digest
                || cancellation.totalMinor !== item.totalMinor
                || !cancellation.placedAt.isEqual(item.placedAt))
              throw new Error('CONFLICTING_CANCELLATION');
          }
          return 'EXISTING';
        }
        if (delta.exists) throw new Error('MISSING_PLACEMENT_CONTRIBUTION');
        const reg = await readRegistration(tx, db, order.id);
        writeRegistration(tx, reg, fields);
        return 'REGISTERED';
      });
      if (result === 'REGISTERED') registered += 1;
    } catch (error) {
      // A concurrent lifecycle write is transient. Keep the page checkpoint
      // unchanged so the next bounded scan re-reads this order and its items.
      if (error.message === 'HISTORICAL_ORDER_CHANGED') throw error;
      const code = /^[A-Z_]+$/.test(error.message) ? error.message : 'VALIDATION_FAILED';
      await db.doc(`orderMetricHistoricalIssues/${generation}_${order.id}`).set({
        schemaVersion: VERSION, generation, orderId: order.id, code,
        observedAt: FieldValue.serverTimestamp(),
      });
      invalid += 1;
    }
  }
  if (page.docs.length) {
    await genRef.update({ lastOrderId: page.docs.at(-1).id,
      invalidCount: FieldValue.increment(invalid),
      scannedCount: FieldValue.increment(page.docs.length),
      registeredCount: FieldValue.increment(registered) });
  }
  return { scanned: page.docs.length, registered, invalid,
    exhausted: page.docs.length < PAGE };
}

async function finishScan(db, generation = GENERATION, writerBarrier = false) {
  if (writerBarrier !== true) throw new Error('WRITER_BARRIER_REQUIRED');
  const ref = db.doc(`orderMetricGenerations/${generation}`);
  const result = await scanPage(db, generation);
  if (!result.exhausted) return { state: 'INITIALIZING', ...result };
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get('state') !== 'INITIALIZING'
        || snap.get('invalidCount') !== 0) return { state: 'INCOMPLETE' };
    tx.update(ref, { state: 'ACTIVE', historyComplete: true,
      writerBarrierVerified: true, completedAt: FieldValue.serverTimestamp() });
    return { state: 'ACTIVE' };
  });
}
module.exports = { PAGE, validateHistorical, initializeEmptyLedgers,
  scanPage, finishScan, beginRebuild, activateRebuild };
