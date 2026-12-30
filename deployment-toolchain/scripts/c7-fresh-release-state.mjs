import { createRequire } from 'node:module';
import { FRESH_PROJECT, OPERATION_ID, RELEASE_SHA } from './c7-fresh-identity.mjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { FieldValue } = require('firebase-admin/firestore');
const REF = 'c7FreshRelease/current';
const STEPS = Object.freeze({
  BOOTSTRAP_VERIFIED: 'ADMISSION_CLOSED',
  ADMISSION_CLOSED: 'ARTIFACTS_DEPLOYED',
  ARTIFACTS_DEPLOYED: 'ARTIFACTS_VERIFIED',
  ARTIFACTS_VERIFIED: 'DATA_VERIFIED',
  DATA_VERIFIED: 'READY_TO_OPEN',
  READY_TO_OPEN: 'OPEN',
});
const DIGEST = /^[0-9a-f]{64}$/;

export function validateTransition({ project, releaseSha, runId, operationId,
  expectedRevision, nextState, evidenceDigest }) {
  if (project !== FRESH_PROJECT || !RELEASE_SHA.test(releaseSha || '')
      || !OPERATION_ID.test(runId || '') || !OPERATION_ID.test(operationId || '')
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
      || !DIGEST.test(evidenceDigest || '')
      || !['BOOTSTRAP_VERIFIED', ...Object.values(STEPS)].includes(nextState))
    throw Error('C7_FRESH_TRANSITION_INVALID');
}

/** Durable CAS and exact-result replay. Evidence is computed by the trusted
 * workflow's collector, never taken from an operator-supplied file. */
export async function transition(db, request) {
  validateTransition(request);
  const ref = db.doc(REF);
  const auditRef = db.doc(`c7FreshReleaseOperations/${request.operationId}`);
  return db.runTransaction(async (tx) => {
    const [current, audit] = await Promise.all([tx.get(ref), tx.get(auditRef)]);
    if (audit.exists) {
      if (JSON.stringify(audit.get('request')) !== JSON.stringify(request)
          || audit.get('state') !== 'SUCCEEDED')
        throw Error('C7_FRESH_OPERATION_CONFLICT');
      return { ...audit.get('result'), replay: true };
    }
    if (request.expectedRevision === 0) {
      if (current.exists || request.nextState !== 'BOOTSTRAP_VERIFIED')
        throw Error('C7_FRESH_STATE_CONFLICT');
    } else if (!current.exists || current.get('schemaVersion') !== 1
        || current.get('project') !== request.project
        || current.get('releaseSha') !== request.releaseSha
        || current.get('runId') !== request.runId
        || current.get('revision') !== request.expectedRevision
        || STEPS[current.get('state')] !== request.nextState
        || request.expectedRevision >= Number.MAX_SAFE_INTEGER)
      throw Error('C7_FRESH_STATE_CONFLICT');
    const result = { state: request.nextState,
      revision: request.expectedRevision + 1,
      project: request.project, releaseSha: request.releaseSha,
      runId: request.runId, evidenceDigest: request.evidenceDigest };
    if (current.exists) tx.update(ref, { ...result, updatedAt: FieldValue.serverTimestamp() });
    else tx.create(ref, { schemaVersion: 1, ...result,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    tx.create(auditRef, { schemaVersion: 1, state: 'SUCCEEDED', request,
      result, recordedAt: FieldValue.serverTimestamp() });
    return { ...result, replay: false };
  });
}

export async function inspect(db, releaseSha, runId) {
  const snap = await db.doc(REF).get();
  if (!snap.exists || snap.get('schemaVersion') !== 1
      || snap.get('project') !== FRESH_PROJECT
      || snap.get('releaseSha') !== releaseSha || snap.get('runId') !== runId
      || !Number.isSafeInteger(snap.get('revision'))
      || !Object.hasOwn(STEPS, snap.get('state')) && snap.get('state') !== 'OPEN')
    throw Error('C7_FRESH_RELEASE_STATE_UNAVAILABLE');
  return snap.data();
}

export async function exactReplay(db, { operationId, releaseSha, runId, nextState }) {
  if (!OPERATION_ID.test(operationId || '') || !RELEASE_SHA.test(releaseSha || '')
      || !OPERATION_ID.test(runId || ''))
    throw Error('C7_FRESH_REPLAY_INVALID');
  const snap = await db.doc(`c7FreshReleaseOperations/${operationId}`).get();
  const request = snap.exists ? snap.get('request') : null;
  if (!snap.exists || snap.get('state') !== 'SUCCEEDED'
      || request?.project !== FRESH_PROJECT || request.releaseSha !== releaseSha
      || request.runId !== runId || request.nextState !== nextState
      || snap.get('result')?.state !== nextState)
    throw Error('C7_FRESH_REPLAY_CONFLICT');
  return { ...snap.get('result'), replay: true };
}
