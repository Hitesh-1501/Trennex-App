import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { assertStagingIdentity, parseArgs, ID } from './c7-staging-identity.mjs';
import { loadCheckpoint, saveCheckpoint } from './c7-remote-checkpoint.mjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { initializeEmptyLedgers, beginRebuild, scanPage, finishScan,
  activateRebuild } = require('./admin/dashboard/order-metrics/metric-initialization.js');
const { safe } = require('./admin/dashboard/order-metrics/metric-policy.js');
const { drain } = require('./admin/dashboard/order-metrics/metric-processor.js');
const { certify } = require('./admin/dashboard/order-metrics/metric-certification.js');
const reconciliation = require('./admin/dashboard/order-metrics/metric-reconciliation.js');
const admission = require('./admin/checkout-admission.js');

const MODES = new Set(['preflight', 'initialize', 'scan', 'finish', 'drain',
  'reconcile', 'reconcile-verify', 'certify', 'activate']);
const BARRIER_MODES = new Set(['initialize', 'finish', 'reconcile',
  'reconcile-verify', 'certify', 'activate']);
const GENERATION = /^g[1-9][0-9]{0,5}$/;

export function validateOperation({ mode, generation, pages, operationId,
  barrierEvidence }) {
  if (!MODES.has(mode) || !GENERATION.test(generation || '')
      || !Number.isInteger(pages) || pages < 1 || pages > 10)
    throw Error('INVALID_METRIC_OPERATION');
  if (mode !== 'preflight' && !ID.test(operationId || ''))
    throw Error('INVALID_OPERATION_ID');
  if (BARRIER_MODES.has(mode)
      && !/^[A-Za-z0-9:_./-]{12,300}$/.test(barrierEvidence || ''))
    throw Error('BARRIER_EVIDENCE_REQUIRED');
  if (mode === 'activate' && generation === 'g1')
    throw Error('INITIAL_GENERATION_CANNOT_ACTIVATE');
}

// Once an operation is STARTED, an exception cannot prove its Firestore writes
// did not commit. Keep the original identity blocked for assisted recovery.
export function uncertainOperationRecord(error) {
  return { state: 'UNCONFIRMED', code: /^[A-Z_]+$/.test(error?.message || '')
    ? error.message : 'METRIC_OPERATION_UNCONFIRMED' };
}

async function inspectLedgers(db, generation) {
  const refs = Array.from({ length: 16 }, (_, lane) => [
    db.doc(`orderMetricIssued/${lane}`), db.doc(`orderMetricApplied/${generation}_${lane}`),
  ]).flat();
  const docs = await db.getAll(...refs);
  return docs.every((doc, index) => doc.exists && doc.get('schemaVersion') === 1
    && doc.get('lane') === Math.floor(index / 2)
    && (index % 2 === 0 ? safe(doc.get('issued'))
      : doc.get('generation') === generation && safe(doc.get('applied'))));
}

async function execute(db, args, options) {
  const { mode, generation, pages } = options;
  const gate = await admission.inspect(db);
  if (mode === 'preflight') {
    const gen = await db.doc(`orderMetricGenerations/${generation}`).get();
    return { gate: gate?.state ?? 'UNAVAILABLE', gateRevision: gate?.revision ?? null,
      ledgersReady: await inspectLedgers(db, generation),
      generationState: gen.exists ? gen.get('state') : 'MISSING' };
  }
  if (!gate || gate.releaseSha !== args.releaseSha
      || gate.releaseId !== `c7_${args.releaseSha.slice(0, 20)}`)
    throw Error('ADMISSION_RELEASE_MISMATCH');
  if (BARRIER_MODES.has(mode) && gate.state !== 'CLOSED')
    throw Error('CHECKOUT_BARRIER_NOT_CLOSED');
  if (BARRIER_MODES.has(mode)) {
    const attestation = await db.doc(`c7BarrierAttestations/${args.releaseSha}`).get();
    if (!attestation.exists || attestation.get('schemaVersion') !== 1
        || attestation.get('project') !== args.project
        || attestation.get('releaseSha') !== args.releaseSha
        || attestation.get('verified') !== true
        || attestation.get('gateRevision') !== gate.revision)
      throw Error('VERIFIED_BARRIER_ATTESTATION_REQUIRED');
  }
  if (mode === 'initialize') {
    if (generation === 'g1') await initializeEmptyLedgers(db, generation);
    else {
      const control = await db.doc('orderMetricControl/current').get();
      if (control.get('building') === generation)
        await initializeEmptyLedgers(db, generation);
      else await beginRebuild(db, generation);
    }
    if (!await inspectLedgers(db, generation)) throw Error('INCOMPLETE_ISSUER_INITIALIZATION');
    return { state: 'INITIALIZED', generation };
  }
  if (mode === 'scan') {
    let result;
    for (let i = 0; i < pages; i += 1) {
      result = await scanPage(db, generation);
      if (result.exhausted) break;
    }
    return result;
  }
  if (mode === 'finish') return finishScan(db, generation, true);
  if (mode === 'drain') return drain(db, { generation, max: Math.min(pages * 4, 40) });
  if (mode === 'reconcile') {
    let { version, state } = await loadCheckpoint(db, args.runId, generation);
    state ||= reconciliation.fresh(generation);
    for (let i = 0; i < pages && state.phase !== 'DONE'; i += 1) {
      const next = await reconciliation.step(db, state);
      const saved = await saveCheckpoint(db, args.runId, generation, version, next);
      version = saved.version;
      state = next;
    }
    return { phase: state.phase, version, issues: state.issues };
  }
  if (mode === 'reconcile-verify') {
    const { state } = await loadCheckpoint(db, args.runId, generation);
    if (!state) throw Error('RECONCILIATION_CHECKPOINT_MISSING');
    return reconciliation.verify(db, state);
  }
  if (mode === 'certify') {
    const gen = await db.doc(`orderMetricGenerations/${generation}`).get();
    if (!gen.exists || gen.get('reconciliationVerified') !== true)
      throw Error('RECONCILIATION_NOT_VERIFIED');
    return certify(db, { generation });
  }
  return activateRebuild(db, generation);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const options = { mode: args.mode, generation: process.env.C7_GENERATION || 'g1',
    pages: Number(process.env.C7_MAX_PAGES || '1'),
    operationId: process.env.C7_OPERATION_ID,
    barrierEvidence: process.env.C7_BARRIER_EVIDENCE };
  validateOperation(options);
  assertStagingIdentity(args);
  initializeApp({ projectId: args.project });
  const db = getFirestore();
  if (options.mode === 'preflight') {
    process.stdout.write(`${JSON.stringify(await execute(db, args, options))}\n`);
    return;
  }
  const auditRef = db.doc(`c7MetricOperatorOperations/${options.operationId}`);
  const fingerprint = JSON.stringify({ args, options });
  try { await auditRef.create({ schemaVersion: 1, fingerprint, state: 'STARTED' }); }
  catch {
    const existing = await auditRef.get();
    if (!existing.exists || existing.get('fingerprint') !== fingerprint)
      throw Error('OPERATION_ID_CONFLICT');
    if (existing.get('state') === 'SUCCEEDED') {
      process.stdout.write(`${JSON.stringify(existing.get('result'))}\n`); return;
    }
    throw Error('OPERATION_OUTCOME_UNCONFIRMED');
  }
  try {
    const result = await execute(db, args, options);
    await auditRef.update({ state: 'SUCCEEDED', result });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    await auditRef.update(uncertainOperationRecord(error));
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
