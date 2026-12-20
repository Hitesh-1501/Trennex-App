'use strict';

const { Timestamp } = require('firebase-admin/firestore');
const { LANES, VERSION, safe, add,
  validateTotals } = require('./metric-policy');
const { utcWindow } = require('../dashboard-metrics');
const { validShard } = require('./metric-certification');

function unavailable(state, recent, pending = null) {
  return { integrityState: state, generation: null, verifiedAsOf: null,
    coverageBoundary: null,
    pendingContributions: pending, totalPlacedOrders: null,
    cancelledOrders: null, nonCancelledOrders: null,
    placedOrderValue: { available: false, reason: 'METRICS_UNAVAILABLE' },
    cancelledPlacedValue: { available: false, reason: 'METRICS_UNAVAILABLE' },
    nonCancelledOrderValue: { available: false, reason: 'METRICS_UNAVAILABLE' },
    collectedPaymentValue: { available: false, reason: 'NO_SETTLEMENT_LEDGER' },
    activity: null, recent };
}
function certificate(data, generation) {
  if (!data || data.schemaVersion !== VERSION || data.generation !== generation
      || data.currency !== 'INR' || !(data.coverageReadTime instanceof Timestamp)
      || !(data.certifiedAt instanceof Timestamp)
      || !Array.isArray(data.positions) || data.positions.length !== LANES
      || !data.positions.every(safe) || !Array.isArray(data.daily)
      || data.daily.length !== 30) throw new Error('INVALID_METRIC_CERTIFICATE');
  validateTotals(data.totals);
  for (const row of data.daily) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.day)) throw new Error('INVALID_METRIC_CERTIFICATE');
    validateTotals(row);
  }
  return data;
}
async function loadMaterializedOrders(db, window, recent) {
  return db.runTransaction(async (tx) => {
    const control = await tx.get(db.doc('orderMetricControl/current'));
    if (!control.exists || control.get('schemaVersion') !== VERSION
        || typeof control.get('active') !== 'string')
      return unavailable('UNINITIALIZED', recent);
    const generation = control.get('active');
    if (!/^g[1-9][0-9]{0,5}$/.test(generation)) return unavailable('INVALID', recent);
    const genRef = db.doc(`orderMetricGenerations/${generation}`);
    const genSnap = await tx.get(genRef);
    if (!genSnap.exists) return unavailable('UNINITIALIZED', recent);
    const gen = genSnap.data();
    if (gen.schemaVersion !== VERSION || !['INITIALIZING', 'ACTIVE',
      'RECONCILIATION_REQUIRED', 'INVALID'].includes(gen.state))
      return unavailable('INVALID', recent);
    if (gen.state === 'INVALID' || gen.state === 'RECONCILIATION_REQUIRED')
      return unavailable(gen.state, recent);
    if (gen.state === 'INITIALIZING' || gen.historyComplete !== true)
      return unavailable('INITIALIZING', recent);
    const issuedRefs = Array.from({ length: LANES }, (_, lane) =>
      db.doc(`orderMetricIssued/${lane}`));
    const appliedRefs = Array.from({ length: LANES }, (_, lane) =>
      db.doc(`orderMetricApplied/${generation}_${lane}`));
    const [issuedSnaps, appliedSnaps] = await Promise.all([
      tx.getAll(...issuedRefs), tx.getAll(...appliedRefs),
    ]);
    const issued = []; let pending = 0;
    for (let lane = 0; lane < LANES; lane += 1) {
      const i = issuedSnaps[lane].data(); const a = appliedSnaps[lane].data();
      if (!issuedSnaps[lane].exists || !appliedSnaps[lane].exists
          || i.schemaVersion !== VERSION || i.lane !== lane || !safe(i.issued)
          || a.schemaVersion !== VERSION || a.generation !== generation
          || a.lane !== lane || !safe(a.applied) || !safe(a.watermark)
          || a.applied > i.issued || a.watermark > a.applied)
        return unavailable('INVALID', recent);
      issued.push(i.issued);
      pending = add(pending, i.issued - a.applied);
    }
    const fullWindow = utcWindow(window.end.getTime() - 1, 30);
    const shardRefs = [];
    for (let lane = 0; lane < LANES; lane += 1) {
      shardRefs.push(db.doc(`orderMetricTotals/${generation}/shards/${lane}`));
      for (const day of fullWindow.dates)
        shardRefs.push(db.doc(`orderMetricDays/${generation}_${day}/shards/${lane}`));
    }
    const shards = await tx.getAll(...shardRefs);
    try {
      let position = 0;
      for (let lane = 0; lane < LANES; lane += 1) {
        const applied = appliedSnaps[lane].data();
        validShard(shards[position++], generation, lane, null, applied);
        for (const day of fullWindow.dates)
          validShard(shards[position++], generation, lane, day,
            applied.days?.[day] || { placedCount: 0, placedValueMinor: 0,
              cancelledCount: 0, cancelledValueMinor: 0 });
      }
    } catch { return unavailable('INVALID', recent, pending); }
    if (typeof gen.currentCertificate !== 'string')
      return unavailable(pending ? 'PENDING_CONTRIBUTIONS' : 'METRICS_UNAVAILABLE', recent, pending);
    const certSnap = await tx.get(db.doc(`orderMetricCertificates/${gen.currentCertificate}`));
    if (!certSnap.exists) return unavailable('INVALID', recent, pending);
    let cert;
    try { cert = certificate(certSnap.data(), generation); }
    catch { return unavailable('INVALID', recent, pending); }
    if (cert.positions.some((position, lane) => position > issued[lane]))
      return unavailable('INVALID', recent, pending);
    if (cert.positions.every((position, lane) => position === issued[lane])) {
      const certified = cert.totals;
      const actual = appliedSnaps.reduce((totals, snap) => {
        for (const key of ['placedCount', 'placedValueMinor', 'cancelledCount',
          'cancelledValueMinor']) totals[key] = add(totals[key], snap.get(key));
        return totals;
      }, { placedCount: 0, placedValueMinor: 0,
        cancelledCount: 0, cancelledValueMinor: 0 });
      if (Object.keys(actual).some((key) => actual[key] !== certified[key]))
        return unavailable('INVALID', recent, pending);
    }
    const current = cert.positions.every((position, lane) =>
      position === issued[lane] && appliedSnaps[lane].get('watermark') === position)
      && cert.endExclusive === window.end.toISOString();
    const state = current ? 'VERIFIED_COMPLETE' : 'VERIFIED_AS_OF';
    const totals = cert.totals;
    const activity = cert.endExclusive === window.end.toISOString()
      && cert.start === utcWindow(window.end.getTime() - 1, 30).start.toISOString()
      ? window.dates.map((date) => {
        const day = cert.daily.find((row) => row.day === date);
        return day ? { date, count: day.placedCount } : null;
      }) : null;
    if (activity?.includes(null)) return unavailable('INVALID', recent, pending);
    const money = (minor) => ({ available: true, minor, currency: 'INR' });
    return { integrityState: state, generation,
      verifiedAsOf: cert.certifiedAt.toDate().toISOString(),
      coverageBoundary: cert.coverageReadTime.toDate().toISOString(),
      pendingContributions: pending,
      totalPlacedOrders: totals.placedCount,
      cancelledOrders: totals.cancelledCount,
      nonCancelledOrders: totals.placedCount - totals.cancelledCount,
      placedOrderValue: money(totals.placedValueMinor),
      cancelledPlacedValue: money(totals.cancelledValueMinor),
      nonCancelledOrderValue: money(totals.placedValueMinor - totals.cancelledValueMinor),
      collectedPaymentValue: { available: false, reason: 'NO_SETTLEMENT_LEDGER' },
      activity, recent };
  });
}
module.exports = { loadMaterializedOrders, unavailable, certificate };
