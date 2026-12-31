'use strict';

const { FieldValue } = require('firebase-admin/firestore');

const REF = 'checkoutAdmission/staging';
const VERSION = 1;
const ID = /^[A-Za-z0-9_-]{8,80}$/;
const SHA = /^[0-9a-f]{40}$/;

function valid(data) {
  return data && data.schemaVersion === VERSION
    && ['OPEN', 'CLOSED'].includes(data.state)
    && ID.test(data.releaseId || '') && SHA.test(data.releaseSha || '')
    && Number.isSafeInteger(data.revision) && data.revision >= 1;
}

async function requireOpen(tx, db) {
  const snap = await tx.get(db.doc(REF));
  if (!snap.exists || !valid(snap.data()) || snap.get('state') !== 'OPEN') {
    const error = new Error('CHECKOUT_ADMISSION_CLOSED');
    error.code = 'CHECKOUT_ADMISSION_CLOSED';
    throw error;
  }
  return snap.get('revision');
}

async function inspect(db) {
  const snap = await db.doc(REF).get();
  return snap.exists && valid(snap.data()) ? snap.data() : null;
}

async function transition(db, { releaseId, releaseSha, operationId, state,
  expectedRevision, barrierEvidence }) {
  if (!ID.test(releaseId || '') || !SHA.test(releaseSha || '')
      || !ID.test(operationId || '') || !['OPEN', 'CLOSED'].includes(state)
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
      || typeof barrierEvidence !== 'string' || barrierEvidence.length < 12
      || barrierEvidence.length > 300) throw new Error('INVALID_ADMISSION_OPERATION');
  const ref = db.doc(REF);
  const auditRef = db.doc(`checkoutAdmissionOperations/${operationId}`);
  return db.runTransaction(async (tx) => {
    const [snap, audit] = await Promise.all([tx.get(ref), tx.get(auditRef)]);
    const request = { releaseId, releaseSha, state, expectedRevision, barrierEvidence };
    if (audit.exists) {
      const prior = audit.get('request');
      if (JSON.stringify(prior) !== JSON.stringify(request)) throw new Error('OPERATION_ID_CONFLICT');
      return { state: audit.get('resultState'), revision: audit.get('resultRevision'), replay: true };
    }
    if (expectedRevision === 0) {
      if (snap.exists || state !== 'CLOSED') throw new Error('ADMISSION_REVISION_CONFLICT');
      tx.create(ref, { schemaVersion: VERSION, state, releaseId, releaseSha,
        revision: 1, updatedAt: FieldValue.serverTimestamp() });
      tx.create(auditRef, { schemaVersion: VERSION, request, resultState: state,
        resultRevision: 1, createdAt: FieldValue.serverTimestamp() });
      return { state, revision: 1, replay: false };
    }
    if (!snap.exists || !valid(snap.data()) || snap.get('revision') !== expectedRevision
        || snap.get('releaseId') !== releaseId || snap.get('releaseSha') !== releaseSha
        || snap.get('state') === state || expectedRevision >= Number.MAX_SAFE_INTEGER)
      throw new Error('ADMISSION_REVISION_CONFLICT');
    if (state === 'OPEN') {
      const { LANES, VERSION: metricVersion, safe } = require('./dashboard/order-metrics/metric-policy');
      const control = await tx.get(db.doc('orderMetricControl/current'));
      const active = control.get('active');
      if (!control.exists || control.get('schemaVersion') !== metricVersion
          || !/^g[1-9][0-9]{0,5}$/.test(active || ''))
        throw new Error('METRIC_GENERATION_NOT_READY');
      const refs = Array.from({ length: LANES }, (_, lane) => [
        db.doc(`orderMetricIssued/${lane}`), db.doc(`orderMetricApplied/${active}_${lane}`),
      ]).flat();
      const metrics = await tx.getAll(...refs);
      for (let lane = 0; lane < LANES; lane += 1) {
        const issued = metrics[lane * 2];
        const applied = metrics[lane * 2 + 1];
        if (!issued.exists || issued.get('schemaVersion') !== metricVersion
            || issued.get('lane') !== lane || !safe(issued.get('issued'))
            || !applied.exists || applied.get('schemaVersion') !== metricVersion
            || applied.get('lane') !== lane || applied.get('generation') !== active
            || !safe(applied.get('applied')))
          throw new Error('METRIC_LEDGER_NOT_READY');
      }
      const generation = await tx.get(db.doc(`orderMetricGenerations/${active}`));
      if (!generation.exists || generation.get('schemaVersion') !== metricVersion
          || (active !== 'g1' && (generation.get('state') !== 'ACTIVE'
            || generation.get('historyComplete') !== true
            || generation.get('reconciliationVerified') !== true
            || typeof generation.get('currentCertificate') !== 'string')))
        throw new Error('METRIC_GENERATION_NOT_READY');
    }
    const revision = expectedRevision + 1;
    tx.update(ref, { state, revision, updatedAt: FieldValue.serverTimestamp() });
    tx.create(auditRef, { schemaVersion: VERSION, request, resultState: state,
      resultRevision: revision, createdAt: FieldValue.serverTimestamp() });
    return { state, revision, replay: false };
  });
}

module.exports = { REF, valid, requireOpen, inspect, transition };
