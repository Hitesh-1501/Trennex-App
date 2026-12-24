'use strict';

const { FieldPath } = require('firebase-admin/firestore');
const { LANES, VERSION, safe, add, checkContribution,
  checkMetricContribution, cancellationId, contribution,
  zero, validateTotals, receiptId } = require('./metric-policy');
const { validateHistorical } = require('./metric-initialization');

const PAGE = 25;
function issue(state, code) {
  state.issues[code] = add(state.issues[code] || 0, 1);
}
function fresh(generation) {
  if (!/^g[1-9][0-9]{0,5}$/.test(generation)) throw new Error('INVALID_GENERATION');
  return { schemaVersion: VERSION, generation, phase: 'ORDERS', cursor: null,
    scannedOrders: 0, scannedContributions: 0, scannedReceipts: 0,
    issues: {}, expectedTotals: Array.from({ length: LANES }, zero),
    expectedDays: {}, startIssued: null,
    baselineCancelledByLane: Array.from({ length: LANES }, () => 0),
    placementContributionsByLane: Array.from({ length: LANES }, () => 0),
    cancellationContributionsByLane: Array.from({ length: LANES }, () => 0) };
}
async function page(db, collection, cursor) {
  let query = db.collection(collection).orderBy(FieldPath.documentId()).limit(PAGE);
  if (cursor) query = query.startAfter(cursor);
  return query.get();
}
function same(a, b) { return Object.keys(zero()).every((key) => a[key] === b[key]); }
function accumulate(before, item) {
  const next = { ...before };
  if (item.type !== 'CANCELLATION') {
    next.placedCount = add(next.placedCount, 1);
    next.placedValueMinor = add(next.placedValueMinor, item.totalMinor);
  }
  if (item.type === 'CANCELLATION' || item.cancelled) {
    next.cancelledCount = add(next.cancelledCount, 1);
    next.cancelledValueMinor = add(next.cancelledValueMinor, item.totalMinor);
  }
  return next;
}
async function step(db, state) {
  if (!state || state.schemaVersion !== VERSION
      || !/^g[1-9][0-9]{0,5}$/.test(state.generation)
      || !Array.isArray(state.placementContributionsByLane)
      || state.placementContributionsByLane.length !== LANES
      || !Array.isArray(state.cancellationContributionsByLane)
      || state.cancellationContributionsByLane.length !== LANES)
    throw new Error('INVALID_RECONCILIATION_CHECKPOINT');
  const next = structuredClone(state);
  if (next.startIssued === null) {
    const refs = Array.from({ length: LANES }, (_, lane) => db.doc(`orderMetricIssued/${lane}`));
    const snaps = await db.getAll(...refs);
    if (snaps.some((snap, lane) => !snap.exists || snap.get('lane') !== lane
        || snap.get('schemaVersion') !== VERSION || !safe(snap.get('issued'))))
      throw new Error('INVALID_ISSUED_LEDGER');
    next.startIssued = snaps.map((snap) => snap.get('issued'));
  }
  if (next.phase === 'ORDERS') {
    const snapshot = await page(db, 'orders', next.cursor);
    for (const order of snapshot.docs) {
      next.scannedOrders = add(next.scannedOrders, 1);
      try {
        const items = await order.ref.collection('items')
          .orderBy(FieldPath.documentId()).limit(51).get();
        const fields = validateHistorical(order.id, order.data(), items.docs);
        const registered = await db.doc(`orderMetricContributions/${order.id}`).get();
        if (!registered.exists) { issue(next, 'MISSING_CONTRIBUTION'); continue; }
        const item = checkContribution(registered.data(), order.id);
        if (item.digest !== contribution({ ...fields, cancelled: item.cancelled,
          lane: item.lane,
          sequence: item.sequence }).digest) issue(next, 'CONFLICTING_CONTRIBUTION');
        const deltaSnap = await db.doc(`orderMetricContributions/${cancellationId(order.id)}`).get();
        if (fields.cancelled !== (item.cancelled || deltaSnap.exists))
          issue(next, 'MISSING_OR_CONFLICTING_CANCELLATION');
        if (item.cancelled && deltaSnap.exists) issue(next, 'DUPLICATE_CANCELLATION');
        if (deltaSnap.exists) {
          const delta = checkMetricContribution(deltaSnap.data(), deltaSnap.id);
          if (delta.placementDigest !== item.digest
              || delta.totalMinor !== item.totalMinor
              || !delta.placedAt.isEqual(item.placedAt))
            issue(next, 'CONFLICTING_CANCELLATION');
        }
      } catch (error) { issue(next, /^[A-Z_]+$/.test(error.message)
        ? error.message : 'INVALID_ORDER'); }
    }
    next.cursor = snapshot.docs.at(-1)?.id || next.cursor;
    if (snapshot.size < PAGE) { next.phase = 'CONTRIBUTIONS'; next.cursor = null; }
    return next;
  }
  if (next.phase === 'CONTRIBUTIONS') {
    const snapshot = await page(db, 'orderMetricContributions', next.cursor);
    for (const doc of snapshot.docs) {
      next.scannedContributions = add(next.scannedContributions, 1);
      try {
        const item = checkMetricContribution(doc.data(), doc.id);
        const order = await db.doc(`orders/${item.orderId}`).get();
        if (!order.exists) issue(next, 'ORPHANED_CONTRIBUTION');
        if (item.type === 'CANCELLATION') {
          const placement = await db.doc(`orderMetricContributions/${item.orderId}`).get();
          if (!placement.exists) { issue(next, 'MISSING_PLACEMENT_CONTRIBUTION'); continue; }
          const baseline = checkContribution(placement.data(), item.orderId);
          if (baseline.cancelled || baseline.digest !== item.placementDigest
              || baseline.totalMinor !== item.totalMinor)
            issue(next, 'CONFLICTING_CANCELLATION');
        }
        const duplicate = await db.collection('orderMetricContributions')
          .where('lane', '==', item.lane).where('sequence', '==', item.sequence).limit(2).get();
        if (duplicate.size !== 1) issue(next, 'DUPLICATE_REGISTRATION');
        const receipt = await db.doc(`orderMetricReceipts/${receiptId(next.generation,
          item.lane, item.sequence)}`).get();
        if (!receipt.exists) { issue(next, 'PENDING_CONTRIBUTION'); continue; }
        if (receipt.get('orderId') !== item.orderId
            || (receipt.get('contributionId') ?? receipt.get('orderId')) !== doc.id
            || receipt.get('digest') !== item.digest
            || receipt.get('generation') !== next.generation)
          { issue(next, 'CONFLICTING_RECEIPT'); continue; }
        next.expectedTotals[item.lane] = accumulate(next.expectedTotals[item.lane], item);
        if (item.type === 'CANCELLATION') next.cancellationContributionsByLane[item.lane] = add(
          next.cancellationContributionsByLane[item.lane], 1);
        else next.placementContributionsByLane[item.lane] = add(
          next.placementContributionsByLane[item.lane], 1);
        if (item.schemaVersion === 1 && item.cancelled)
          next.baselineCancelledByLane[item.lane] = add(
            next.baselineCancelledByLane[item.lane], 1);
        const dayKey = `${item.day}_${item.lane}`;
        next.expectedDays[dayKey] = accumulate(next.expectedDays[dayKey] || zero(), item);
      } catch (error) { issue(next, /^[A-Z_]+$/.test(error.message)
        ? error.message : 'INVALID_CONTRIBUTION'); }
    }
    next.cursor = snapshot.docs.at(-1)?.id || next.cursor;
    if (snapshot.size < PAGE) { next.phase = 'RECEIPTS'; next.cursor = null; }
    return next;
  }
  if (next.phase === 'RECEIPTS') {
    const snapshot = await page(db, 'orderMetricReceipts', next.cursor);
    for (const doc of snapshot.docs) {
      next.scannedReceipts = add(next.scannedReceipts, 1);
      const receipt = doc.data();
      if (receipt.generation !== next.generation) continue;
      const contributionId = receipt.contributionId ?? receipt.orderId;
      const item = await db.doc(`orderMetricContributions/${contributionId}`).get();
      if (!item.exists) { issue(next, 'ORPHANED_RECEIPT'); continue; }
      try {
        const checked = checkMetricContribution(item.data(), contributionId);
        if (checked.digest !== receipt.digest || checked.lane !== receipt.lane
            || checked.sequence !== receipt.sequence
          || checked.orderId !== receipt.orderId
          || doc.id !== receiptId(next.generation, checked.lane, checked.sequence))
          issue(next, 'CONFLICTING_RECEIPT');
      } catch { issue(next, 'INVALID_RECEIPT'); }
    }
    next.cursor = snapshot.docs.at(-1)?.id || next.cursor;
    if (snapshot.size < PAGE) { next.phase = 'COUNTERS'; next.cursor = null; }
    return next;
  }
  if (next.phase === 'COUNTERS') {
    for (let lane = 0; lane < LANES; lane += 1) {
      const [counter, applied] = await Promise.all([
        db.doc(`orderMetricTotals/${next.generation}/shards/${lane}`).get(),
        db.doc(`orderMetricApplied/${next.generation}_${lane}`).get(),
      ]);
      const expected = next.expectedTotals[lane];
      try { validateTotals(expected); } catch { issue(next, 'INVALID_METRIC_TOTALS'); }
      if (!counter.exists && !same(expected, zero())) issue(next, 'MISSING_METRIC_SHARD');
      else if (counter.exists && (counter.get('schemaVersion') !== VERSION
          || counter.get('generation') !== next.generation || counter.get('lane') !== lane
          || counter.get('day') !== null || counter.get('currency') !== 'INR'
          || !same(counter.data(), expected))) issue(next, 'COUNTER_DRIFT');
      const placements = next.placementContributionsByLane[lane];
      const cancellations = next.cancellationContributionsByLane[lane];
      const baseline = next.baselineCancelledByLane[lane];
      if (expected.placedCount !== placements
          || expected.cancelledCount !== add(baseline, cancellations)
          || cancellations > placements - baseline)
        issue(next, 'CONTRIBUTION_COUNT_DRIFT');
      if (!applied.exists || applied.get('schemaVersion') !== VERSION
          || applied.get('generation') !== next.generation || applied.get('lane') !== lane
          || applied.get('applied') !== add(placements, cancellations)
          || applied.get('watermark') !== next.startIssued[lane])
        issue(next, 'APPLIED_LEDGER_DRIFT');
    }
    for (const [key, expected] of Object.entries(next.expectedDays)) {
      try { validateTotals(expected); } catch { issue(next, 'INVALID_METRIC_TOTALS'); }
      const lane = Number(key.slice(11));
      const day = key.slice(0, 10);
      const snap = await db.doc(`orderMetricDays/${next.generation}_${day}/shards/${lane}`).get();
      const marker = await db.doc(`orderMetricDayMarkers/${next.generation}_${day}_${lane}`).get();
      if (!snap.exists) issue(next, 'MISSING_DAILY_SHARD');
      else if (snap.get('schemaVersion') !== VERSION
          || snap.get('generation') !== next.generation || snap.get('lane') !== lane
          || snap.get('day') !== day || snap.get('currency') !== 'INR'
          || !same(snap.data(), expected)) issue(next, 'DAILY_COUNTER_DRIFT');
      if (!marker.exists || marker.get('schemaVersion') !== VERSION
          || marker.get('generation') !== next.generation
          || marker.get('day') !== day || marker.get('lane') !== lane
          || !same(marker.data(), expected))
        issue(next, 'MISSING_DAY_MARKER');
    }
    const refs = Array.from({ length: LANES }, (_, lane) => db.doc(`orderMetricIssued/${lane}`));
    const current = await db.getAll(...refs);
    if (current.some((snap, lane) => !snap.exists
        || snap.get('issued') !== next.startIssued[lane])) issue(next, 'CONCURRENT_REGISTRATION');
    next.phase = 'DAY_SHARDS'; next.cursor = null;
    return next;
  }
  if (next.phase === 'DAY_SHARDS') {
    const snapshot = await page(db, 'orderMetricDays', next.cursor);
    for (const doc of snapshot.docs) {
      if (!doc.id.startsWith(`${next.generation}_`)) continue;
      const day = doc.id.slice(next.generation.length + 1);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        issue(next, 'INVALID_DAILY_BUCKET'); continue;
      }
      const shards = await doc.ref.collection('shards').orderBy(FieldPath.documentId())
        .limit(LANES + 1).get();
      if (shards.size > LANES) issue(next, 'EXTRA_DAILY_SHARD');
      for (const shard of shards.docs) {
        const lane = Number(shard.id);
        const expected = next.expectedDays[`${day}_${lane}`] || zero();
        if (!Number.isInteger(lane) || lane < 0 || lane >= LANES
            || String(lane) !== shard.id || shard.get('schemaVersion') !== VERSION
            || shard.get('generation') !== next.generation
            || shard.get('lane') !== lane || shard.get('day') !== day
            || shard.get('currency') !== 'INR' || !same(shard.data(), expected))
          issue(next, 'DAILY_COUNTER_DRIFT');
      }
    }
    next.cursor = snapshot.docs.at(-1)?.id || next.cursor;
    if (snapshot.size < PAGE) { next.phase = 'DONE'; next.cursor = null; }
    return next;
  }
  return next;
}
async function verify(db, state) {
  if (state?.phase !== 'DONE' || Object.keys(state.issues).length !== 0
      || !Array.isArray(state.startIssued) || state.startIssued.length !== LANES)
    throw new Error('RECONCILIATION_INCOMPLETE');
  return db.runTransaction(async (tx) => {
    const refs = Array.from({ length: LANES }, (_, lane) => db.doc(`orderMetricIssued/${lane}`));
    const issued = await tx.getAll(...refs);
    if (issued.some((snap, lane) => !snap.exists
        || snap.get('issued') !== state.startIssued[lane]))
      throw new Error('CONCURRENT_REGISTRATION');
    const ref = db.doc(`orderMetricGenerations/${state.generation}`);
    const gen = await tx.get(ref);
    if (!gen.exists || gen.get('historyComplete') !== true)
      throw new Error('GENERATION_INCOMPLETE');
    tx.update(ref, { reconciliationVerified: true });
    return { state: 'RECONCILED', generation: state.generation };
  });
}
module.exports = { PAGE, fresh, step, verify };
