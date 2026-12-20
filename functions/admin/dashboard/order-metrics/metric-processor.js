'use strict';

const { FieldValue, FieldPath } = require('firebase-admin/firestore');
const { LANES, GENERATION, VERSION, safe, add, checkContribution,
  zero, validateTotals, applyTotals, receiptId } = require('./metric-policy');

const MAX_PER_RUN = 80;
const PER_LANE = 5;
const MAX_DURATION_MS = 45_000;
const WATERMARK_STEP = 20;

function counter(ref, snap, generation, lane, expected, day = null) {
  if (!snap.exists) {
    if (expected.placedCount !== 0) throw new Error('MISSING_METRIC_SHARD');
    return zero();
  }
  const data = snap.data();
  if (data.schemaVersion !== VERSION || data.generation !== generation
      || data.lane !== lane || data.currency !== 'INR'
      || data.day !== day) throw new Error('INVALID_METRIC_SHARD');
  const totals = validateTotals(data);
  if (Object.keys(zero()).some((key) => totals[key] !== expected[key]))
    throw new Error('COUNTER_DRIFT');
  return totals;
}
function ledger(snap, generation, lane) {
  if (!snap.exists) throw new Error('MISSING_APPLIED_LEDGER');
  const data = snap.data();
  if (data.schemaVersion !== VERSION || data.generation !== generation
      || data.lane !== lane || !safe(data.applied) || !safe(data.watermark)
      || data.watermark > data.applied || !data.days
      || typeof data.days !== 'object' || Array.isArray(data.days))
    throw new Error('INVALID_APPLIED_LEDGER');
  validateTotals(data);
  return data;
}
function expectedFrom(data) {
  return Object.fromEntries(Object.keys(zero()).map((key) => [key, data[key]]));
}
async function processOne(db, generation, orderId, now = Date.now()) {
  const contributionRef = db.doc(`orderMetricContributions/${orderId}`);
  return db.runTransaction(async (tx) => {
    const contributionSnap = await tx.get(contributionRef);
    if (!contributionSnap.exists) throw new Error('MISSING_CONTRIBUTION');
    const item = checkContribution(contributionSnap.data(), orderId);
    const generationRef = db.doc(`orderMetricGenerations/${generation}`);
    const issuedRef = db.doc(`orderMetricIssued/${item.lane}`);
    const appliedRef = db.doc(`orderMetricApplied/${generation}_${item.lane}`);
    const receiptRef = db.doc(`orderMetricReceipts/${receiptId(generation, item.lane, item.sequence)}`);
    const totalRef = db.doc(`orderMetricTotals/${generation}/shards/${item.lane}`);
    const dailyRef = db.doc(`orderMetricDays/${generation}_${item.day}/shards/${item.lane}`);
    const dayMarkerRef = db.doc(`orderMetricDayMarkers/${generation}_${item.day}_${item.lane}`);
    const [genSnap, issuedSnap, appliedSnap, receiptSnap, totalSnap, dailySnap, dayMarkerSnap] =
      await Promise.all([generationRef, issuedRef, appliedRef, receiptRef,
        totalRef, dailyRef, dayMarkerRef].map((ref) => tx.get(ref)));
    const gen = genSnap.data();
    if (!genSnap.exists || gen.schemaVersion !== VERSION || !['INITIALIZING',
      'ACTIVE', 'RECONCILIATION_REQUIRED'].includes(gen.state))
      throw new Error('GENERATION_UNAVAILABLE');
    const issued = issuedSnap.data();
    if (!issuedSnap.exists || issued.schemaVersion !== VERSION
        || issued.lane !== item.lane || !safe(issued.issued)
        || item.sequence > issued.issued) throw new Error('UNREGISTERED_CONTRIBUTION');
    if (receiptSnap.exists) {
      const receipt = receiptSnap.data();
      if (receipt.generation !== generation || receipt.orderId !== orderId
          || receipt.digest !== item.digest || receipt.lane !== item.lane
          || receipt.sequence !== item.sequence) throw new Error('CONFLICTING_RECEIPT');
      return 'ALREADY_APPLIED';
    }
    const applied = ledger(appliedSnap, generation, item.lane);
    if (applied.applied >= issued.issued) throw new Error('INVALID_APPLIED_COUNT');
    const expectedTotal = expectedFrom(applied);
    const currentTotal = counter(totalRef, totalSnap, generation,
      item.lane, expectedTotal);
    const recentCutoff = new Date(now - 36 * 86_400_000).toISOString().slice(0, 10);
    const recent = item.day >= recentCutoff;
    const expectedDaily = recent ? (applied.days[item.day] || zero()) : null;
    let markerTotals = null;
    if (dayMarkerSnap.exists) {
      const marker = dayMarkerSnap.data();
      if (marker.schemaVersion !== VERSION || marker.generation !== generation
          || marker.lane !== item.lane || marker.day !== item.day)
        throw new Error('INVALID_DAY_MARKER');
      markerTotals = validateTotals(marker);
      if (!dailySnap.exists) throw new Error('MISSING_METRIC_SHARD');
    } else if (dailySnap.exists) throw new Error('MISSING_DAY_MARKER');
    let currentDaily;
    if (recent) currentDaily = counter(dailyRef, dailySnap, generation,
      item.lane, expectedDaily, item.day);
    else if (dailySnap.exists) {
      const data = dailySnap.data();
      if (data.schemaVersion !== VERSION || data.generation !== generation
          || data.lane !== item.lane || data.day !== item.day || data.currency !== 'INR')
        throw new Error('INVALID_METRIC_SHARD');
      currentDaily = validateTotals(data);
    } else currentDaily = zero();
    if (markerTotals && Object.keys(zero()).some((key) =>
      markerTotals[key] !== currentDaily[key])) throw new Error('COUNTER_DRIFT');
    const nextTotal = applyTotals(currentTotal, item);
    const nextDaily = applyTotals(currentDaily, item);
    const days = Object.fromEntries(Object.entries(applied.days)
      .filter(([day]) => day >= recentCutoff));
    if (recent) days[item.day] = nextDaily;
    tx.create(receiptRef, { schemaVersion: VERSION, generation, orderId,
      digest: item.digest, lane: item.lane, sequence: item.sequence,
      appliedAt: FieldValue.serverTimestamp() });
    tx.set(totalRef, { schemaVersion: VERSION, generation, lane: item.lane,
      day: null, currency: 'INR', ...nextTotal,
      updatedAt: FieldValue.serverTimestamp() });
    tx.set(dailyRef, { schemaVersion: VERSION, generation, lane: item.lane,
      day: item.day, currency: 'INR', ...nextDaily,
      updatedAt: FieldValue.serverTimestamp() });
    tx.set(dayMarkerRef, { schemaVersion: VERSION, generation,
      lane: item.lane, day: item.day, ...nextDaily });
    tx.update(appliedRef, { applied: add(applied.applied, 1),
      ...nextTotal, days, updatedAt: FieldValue.serverTimestamp() });
    return 'APPLIED';
  });
}
async function advanceLane(db, generation, lane) {
  const appliedRef = db.doc(`orderMetricApplied/${generation}_${lane}`);
  const issuedRef = db.doc(`orderMetricIssued/${lane}`);
  return db.runTransaction(async (tx) => {
    const [appliedSnap, issuedSnap] = await Promise.all([
      tx.get(appliedRef), tx.get(issuedRef),
    ]);
    const applied = ledger(appliedSnap, generation, lane);
    const issued = issuedSnap.data();
    if (!issuedSnap.exists || issued.schemaVersion !== VERSION
        || issued.lane !== lane || !safe(issued.issued)
        || applied.applied > issued.issued) throw new Error('INVALID_ISSUED_LEDGER');
    let watermark = applied.watermark;
    const end = Math.min(issued.issued, watermark + WATERMARK_STEP);
    for (let sequence = watermark + 1; sequence <= end; sequence += 1) {
      const receipt = await tx.get(db.doc(`orderMetricReceipts/${receiptId(generation, lane, sequence)}`));
      if (!receipt.exists) break;
      const record = receipt.data();
      if (record.generation !== generation || record.lane !== lane
          || record.sequence !== sequence || typeof record.orderId !== 'string')
        throw new Error('INVALID_RECEIPT');
      const itemSnap = await tx.get(db.doc(`orderMetricContributions/${record.orderId}`));
      if (!itemSnap.exists) throw new Error('ORPHANED_RECEIPT');
      const item = checkContribution(itemSnap.data(), record.orderId);
      if (item.lane !== lane || item.sequence !== sequence
          || item.digest !== record.digest) throw new Error('INVALID_RECEIPT');
      watermark = sequence;
    }
    if (watermark !== applied.watermark) tx.update(appliedRef, { watermark });
    return watermark;
  });
}
async function discoverLane(db, generation, lane, cap, process = processOne) {
  const issuedSnap = await db.doc(`orderMetricIssued/${lane}`).get();
  const issued = issuedSnap.data();
  if (!issuedSnap.exists || issued.schemaVersion !== VERSION || issued.lane !== lane
      || !safe(issued.issued)) throw new Error('INVALID_ISSUED_LEDGER');
  const cursorRef = db.doc(`orderMetricDiscovery/${generation}_${lane}`);
  const cursorSnap = await cursorRef.get();
  const cursor = cursorSnap.exists && safe(cursorSnap.get('nextSequence'))
    && cursorSnap.get('nextSequence') >= 1 && cursorSnap.get('nextSequence') <= issued.issued
    ? cursorSnap.get('nextSequence') : 1;
  const page = await db.collection('orderMetricContributions')
    .where('lane', '==', lane).where('sequence', '>=', cursor)
    .orderBy('sequence').orderBy(FieldPath.documentId()).limit(cap).get();
  const results = [];
  for (const doc of page.docs) {
    try { results.push({ id: doc.id, state: await process(db, generation, doc.id) }); }
    catch (error) {
      const code = /^[A-Z_]+$/.test(error.message) ? error.message : 'PROCESSING_UNAVAILABLE';
      await db.doc(`orderMetricFailures/${generation}_${doc.id}`).set({
        schemaVersion: VERSION, generation, orderId: doc.id, code,
        updatedAt: FieldValue.serverTimestamp(),
      });
      results.push({ id: doc.id, state: 'FAILED', code });
    }
  }
  const last = page.docs.at(-1);
  const nextSequence = last && last.get('sequence') < issued.issued
    ? last.get('sequence') + 1 : 1;
  await cursorRef.set({ schemaVersion: VERSION, generation, lane,
    nextSequence, updatedAt: FieldValue.serverTimestamp() });
  await advanceLane(db, generation, lane);
  return results;
}
async function drain(db, { generation = GENERATION, now = Date.now,
  max = MAX_PER_RUN } = {}) {
  if (!safe(max) || max < 1 || max > MAX_PER_RUN) throw new Error('INVALID_BATCH');
  const generationSnap = await db.doc(`orderMetricGenerations/${generation}`).get();
  if (!generationSnap.exists || !['INITIALIZING', 'ACTIVE',
    'RECONCILIATION_REQUIRED'].includes(generationSnap.get('state')))
    return { inspected: 0, applied: 0, failed: 0, state: 'UNINITIALIZED' };
  const started = now();
  const results = [];
  // Rotate the first lane each five-minute window so the duration cap cannot
  // repeatedly favor low-numbered lanes during a sustained backlog.
  const firstLane = Math.floor(started / 300_000) % LANES;
  for (let index = 0; index < LANES && results.length < max; index += 1) {
    if (now() - started >= MAX_DURATION_MS) break;
    const lane = (firstLane + index) % LANES;
    // Reserve capacity for later lanes when a scheduled run is capped at 40.
    const remainingLanes = LANES - index;
    const capacity = Math.min(PER_LANE,
      Math.floor((max - results.length) / remainingLanes));
    if (capacity < 1) break;
    const page = await discoverLane(db, generation, lane, capacity);
    results.push(...page);
  }
  return { inspected: results.length, applied: results.filter((r) => r.state === 'APPLIED').length,
    failed: results.filter((r) => r.state === 'FAILED').length };
}
module.exports = { MAX_PER_RUN, PER_LANE, MAX_DURATION_MS, processOne,
  advanceLane, discoverLane, drain };
