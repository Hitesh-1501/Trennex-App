'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { valid, requireOpen, transition } = require('./checkout-admission');

const releaseId = 'release_c7_01';
const releaseSha = 'a'.repeat(40);
const evidence = 'reviewed-staging-barrier-evidence';

test('admission defaults closed and validates strict state', async () => {
  const tx = { get: async () => ({ exists: false }) };
  await assert.rejects(requireOpen(tx, { doc: () => ({}) }), /CHECKOUT_ADMISSION_CLOSED/);
  assert.equal(valid({ schemaVersion: 1, state: 'OPEN', releaseId, releaseSha,
    revision: 1 }), true);
  assert.equal(valid({ schemaVersion: 1, state: 'OPEN', releaseId, releaseSha,
    revision: 0 }), false);
});

test('operator rejects malformed requests before touching Firestore', async () => {
  const db = { doc: () => { throw Error('database touched'); } };
  await assert.rejects(transition(db, { releaseId, releaseSha, operationId: 'bad',
    state: 'OPEN', expectedRevision: 0, barrierEvidence: evidence }),
  /INVALID_ADMISSION_OPERATION/);
});

test('operator creates closed gate and records exact replay', async () => {
  const writes = [];
  const db = { doc: (path) => ({ path }), runTransaction: async (fn) => fn({
    get: async () => ({ exists: false }), create: (ref, value) => writes.push([ref.path, value]),
  }) };
  const input = { releaseId, releaseSha, operationId: 'operation_01',
    state: 'CLOSED', expectedRevision: 0, barrierEvidence: evidence };
  assert.deepEqual(await transition(db, input), { state: 'CLOSED', revision: 1, replay: false });
  assert.equal(writes.length, 2);
  assert.equal(writes[0][0], 'checkoutAdmission/staging');
  assert.equal(writes[1][0], 'checkoutAdmissionOperations/operation_01');
});

test('operator reopens against the active certified candidate generation', async () => {
  const snap = (value) => ({ exists: true, get: (key) => value[key], data: () => value });
  const paths = [];
  const db = { doc: (path) => ({ path }), runTransaction: async (fn) => fn({
    get: async (ref) => {
      paths.push(ref.path);
      if (ref.path === 'checkoutAdmission/staging') return snap({ schemaVersion: 1,
        state: 'CLOSED', releaseId, releaseSha, revision: 1 });
      if (ref.path === 'checkoutAdmissionOperations/operation_02') return { exists: false };
      if (ref.path === 'orderMetricControl/current')
        return snap({ schemaVersion: 1, active: 'g2' });
      if (ref.path === 'orderMetricGenerations/g2') return snap({ schemaVersion: 1,
        state: 'ACTIVE', historyComplete: true, reconciliationVerified: true,
        currentCertificate: 'certificate_02' });
      throw Error(`unexpected read ${ref.path}`);
    },
    getAll: async (...refs) => refs.map((ref) => {
      paths.push(ref.path);
      const lane = Number(ref.path.split('/')[1].replace(/^g2_/, ''));
      return snap(ref.path.startsWith('orderMetricIssued/')
        ? { schemaVersion: 1, lane, issued: 0 }
        : { schemaVersion: 1, generation: 'g2', lane, applied: 0 });
    }),
    update: () => {}, create: () => {},
  }) };
  const result = await transition(db, { releaseId, releaseSha,
    operationId: 'operation_02', state: 'OPEN', expectedRevision: 1,
    barrierEvidence: evidence });
  assert.equal(result.state, 'OPEN');
  assert(paths.includes('orderMetricGenerations/g2'));
  assert(!paths.some((path) => path.startsWith('orderMetricApplied/g1_')));
});
