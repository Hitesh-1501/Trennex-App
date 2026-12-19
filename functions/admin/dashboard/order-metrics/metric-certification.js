'use strict';

const { createHash } = require('node:crypto');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { LANES, GENERATION, VERSION, safe, add, zero,
  validateTotals } = require('./metric-policy');
const { utcWindow } = require('../dashboard-metrics');

function totalsOf(data) {
  validateTotals(data);
  return Object.fromEntries(Object.keys(zero()).map((key) => [key, data[key]]));
}
function sum(a, b) {
  return Object.fromEntries(Object.keys(zero()).map((key) => [key, add(a[key], b[key])]));
}
function same(a, b) { return Object.keys(zero()).every((key) => a[key] === b[key]); }
function validIssued(snap, lane) {
  const data = snap.data();
  if (!snap.exists || data.schemaVersion !== VERSION || data.lane !== lane
      || !safe(data.issued)) throw new Error('INVALID_ISSUED_LEDGER');
  return data.issued;
}
function validApplied(snap, generation, lane) {
  const data = snap.data();
  if (!snap.exists || data.schemaVersion !== VERSION || data.generation !== generation
      || data.lane !== lane || !safe(data.applied) || !safe(data.watermark)
      || data.watermark > data.applied || !data.days || typeof data.days !== 'object')
    throw new Error('INVALID_APPLIED_LEDGER');
  validateTotals(data);
  return data;
}
function validShard(snap, generation, lane, day, expected) {
  if (!snap.exists) {
    if (!same(expected, zero())) throw new Error('MISSING_METRIC_SHARD');
    return zero();
  }
  const data = snap.data();
  if (data.schemaVersion !== VERSION || data.generation !== generation
      || data.lane !== lane || data.day !== day || data.currency !== 'INR')
    throw new Error('INVALID_METRIC_SHARD');
  const totals = totalsOf(data);
  if (!same(totals, expected)) throw new Error('COUNTER_DRIFT');
  return totals;
}
function certificateId(generation, positions, lastDay) {
  return `${generation}_${createHash('sha256').update(JSON.stringify([positions, lastDay]))
    .digest('hex').slice(0, 32)}`;
}
async function certify(db, { generation = GENERATION, now = Date.now(),
  minimumIntervalMs = 0 } = {}) {
  const window = utcWindow(now, 30);
  const genRef = db.doc(`orderMetricGenerations/${generation}`);
  return db.runTransaction(async (tx) => {
    const genSnap = await tx.get(genRef);
    const gen = genSnap.data();
    if (!genSnap.exists || gen.schemaVersion !== VERSION || gen.state !== 'ACTIVE'
        || gen.historyComplete !== true || !(genSnap.readTime instanceof Timestamp))
      return { state: 'UNAVAILABLE' };
    if (gen.currentCertificate && minimumIntervalMs > 0) {
      const latest = await tx.get(db.doc(`orderMetricCertificates/${gen.currentCertificate}`));
      if (latest.exists && latest.get('certifiedAt') instanceof Timestamp
          && now - latest.get('certifiedAt').toMillis() < minimumIntervalMs)
        return { state: 'THROTTLED', id: gen.currentCertificate };
    }
    const issuedRefs = Array.from({ length: LANES }, (_, lane) => db.doc(`orderMetricIssued/${lane}`));
    const appliedRefs = Array.from({ length: LANES }, (_, lane) => db.doc(`orderMetricApplied/${generation}_${lane}`));
    const [issuedSnaps, appliedSnaps] = await Promise.all([
      tx.getAll(...issuedRefs), tx.getAll(...appliedRefs),
    ]);
    const issued = issuedSnaps.map(validIssued);
    const applied = appliedSnaps.map((snap, lane) => validApplied(snap, generation, lane));
    if (issued.some((count, lane) => applied[lane].watermark !== count
        || applied[lane].applied !== count)) return { state: 'PENDING' };
    let totals = zero();
    const daily = Object.fromEntries(window.dates.map((day) => [day, zero()]));
    const shardRefs = [];
    for (let lane = 0; lane < LANES; lane += 1) {
      shardRefs.push(db.doc(`orderMetricTotals/${generation}/shards/${lane}`));
      for (const day of window.dates)
        shardRefs.push(db.doc(`orderMetricDays/${generation}_${day}/shards/${lane}`));
    }
    const snapshots = await tx.getAll(...shardRefs);
    let index = 0;
    for (let lane = 0; lane < LANES; lane += 1) {
      totals = sum(totals, validShard(snapshots[index++], generation,
        lane, null, totalsOf(applied[lane])));
      for (const day of window.dates) {
        const expected = applied[lane].days[day] || zero();
        daily[day] = sum(daily[day], validShard(snapshots[index++],
          generation, lane, day, expected));
      }
    }
    const id = certificateId(generation, issued, window.dates.at(-1));
    const certRef = db.doc(`orderMetricCertificates/${id}`);
    const existing = await tx.get(certRef);
    if (existing.exists) {
      if (existing.get('generation') !== generation
          || JSON.stringify(existing.get('positions')) !== JSON.stringify(issued)
          || JSON.stringify(existing.get('totals')) !== JSON.stringify(totals)
          || JSON.stringify(existing.get('daily')) !== JSON.stringify(
            window.dates.map((day) => ({ day, ...daily[day] }))))
        throw new Error('CONFLICTING_CERTIFICATE');
      if (gen.currentCertificate !== id) tx.update(genRef, { currentCertificate: id });
      return { state: 'VERIFIED_COMPLETE', id };
    }
    const retained = Array.isArray(gen.recentCertificates)
      ? gen.recentCertificates.filter((value) => typeof value === 'string') : [];
    const recentCertificates = [...retained.filter((value) => value !== id), id];
    const removed = recentCertificates.length > 32 ? recentCertificates.shift() : null;
    tx.create(certRef, { schemaVersion: VERSION, generation, positions: issued,
      currency: 'INR', coverageReadTime: genSnap.readTime,
      certifiedAt: FieldValue.serverTimestamp(), totals,
      daily: window.dates.map((day) => ({ day, ...daily[day] })),
      start: window.start.toISOString(), endExclusive: window.end.toISOString() });
    if (removed) tx.delete(db.doc(`orderMetricCertificates/${removed}`));
    tx.update(genRef, { currentCertificate: id, recentCertificates,
      updatedAt: FieldValue.serverTimestamp() });
    return { state: 'VERIFIED_COMPLETE', id };
  });
}

module.exports = { certify, validIssued, validApplied, validShard, certificateId };
